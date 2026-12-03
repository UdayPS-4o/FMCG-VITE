// Salary payments: what staff have earned, payment requests, bank accounts,
// and the monthly settlement paid on the 10th of the next month.
//
// Rules
// - Daily rate = monthly salary ÷ days in that month (same as Calculate Salary).
// - Requestable = working-day salary (present + ½ × half days) of every unpaid
//   month, minus advances already paid from those months, minus 5 days' salary
//   kept on hold, minus any request still waiting. Paid weekly offs are never
//   requestable: they are paid with the monthly settlement on the 10th.
// - Advances are taken from the oldest unpaid month first.
// - A month is unpaid until admin pays its settlement here.
//
// Data lives in server/db/salary/*.json next to the existing calculations.json.
const express = require('express');
const router = express.Router();
const fs = require('fs').promises;
const path = require('path');
const crypto = require('crypto');
const jwt = require('jsonwebtoken');
const payouts = require('./payouts');
const { sendNotificationToAdmins, sendNotificationToUsers } = require('./push');
require('dotenv').config();

const JWT_SECRET = process.env.JWT_SECRET || 'your-secret-key-here';
const DB = path.join(__dirname, '..', 'db');
const SAL = path.join(DB, 'salary');
const FILES = {
  config: path.join(SAL, 'config.json'),
  profiles: path.join(SAL, 'profiles.json'),
  accounts: path.join(SAL, 'accounts.json'),
  requests: path.join(SAL, 'requests.json'),
  settlements: path.join(SAL, 'settlements.json'),
  calculations: path.join(SAL, 'calculations.json'),
  records: path.join(DB, 'attendance', 'records.json'),
  attSettings: path.join(DB, 'attendance', 'settings.json'),
  users: path.join(DB, 'users.json'),
};

const HOLD_DAYS = 5;
const PAYDAY = 10; // salary for a month is paid on the 10th of the next month
const MAX_ACCOUNTS = 3;

// ─── small helpers ───────────────────────────────────────────────────────────
const readJson = async (file, fallback) => {
  try {
    return JSON.parse(await fs.readFile(file, 'utf8'));
  } catch (e) {
    if (e.code === 'ENOENT') return fallback;
    throw e;
  }
};
const writeJson = async (file, data) => {
  await fs.mkdir(path.dirname(file), { recursive: true });
  const tmp = `${file}.tmp`;
  await fs.writeFile(tmp, JSON.stringify(data, null, 2));
  await fs.rename(tmp, file);
};

// records.json holds selfies and is large: re-parse only when it changes
let recordsCache = { mtime: 0, data: [] };
const readRecords = async () => {
  try {
    const st = await fs.stat(FILES.records);
    if (st.mtimeMs !== recordsCache.mtime) {
      recordsCache = { mtime: st.mtimeMs, data: JSON.parse(await fs.readFile(FILES.records, 'utf8')) };
    }
    return recordsCache.data;
  } catch (e) {
    if (e.code === 'ENOENT') return [];
    throw e;
  }
};

// One writer at a time so two clicks can't both pay out of the same balance
let lockChain = Promise.resolve();
const withLock = (fn) => {
  const run = lockChain.then(() => fn());
  lockChain = run.catch(() => {});
  return run;
};

const round2 = (n) => Math.round(n * 100) / 100;
const istToday = () => new Date(Date.now() + 5.5 * 3600 * 1000).toISOString().slice(0, 10);
const daysIn = (ym) => { const [y, m] = ym.split('-').map(Number); return new Date(Date.UTC(y, m, 0)).getUTCDate(); };
const lastDay = (ym) => `${ym}-${String(daysIn(ym)).padStart(2, '0')}`;
const addMonths = (ym, n) => {
  const [y, m] = ym.split('-').map(Number);
  const d = new Date(Date.UTC(y, m - 1 + n, 1));
  return d.toISOString().slice(0, 7);
};
const addDays = (date, n) => {
  const d = new Date(`${date}T00:00:00Z`);
  d.setUTCDate(d.getUTCDate() + n);
  return d.toISOString().slice(0, 10);
};
const dow = (date) => new Date(`${date}T00:00:00Z`).getUTCDay();
const dueDate = (ym) => `${addMonths(ym, 1)}-${String(PAYDAY).padStart(2, '0')}`;
const newId = (prefix) => `${prefix}_${Date.now()}_${crypto.randomBytes(3).toString('hex')}`;
const MONTH_RE = /^\d{4}-(0[1-9]|1[0-2])$/;

const maskAccount = (n) => `••••${String(n || '').slice(-4)}`;

// ─── auth ────────────────────────────────────────────────────────────────────
const verifyToken = (req, res, next) => {
  const token = (req.headers.authorization || '').split(' ')[1];
  if (!token) return res.status(401).json({ success: false, message: 'Access token required' });
  try {
    req.user = jwt.verify(token, JWT_SECRET);
    next();
  } catch {
    return res.status(403).json({ success: false, message: 'Invalid or expired token' });
  }
};
const requireAdmin = async (req, res, next) => {
  try {
    const users = await readJson(FILES.users, []);
    const u = users.find(x => Number(x.id) === Number(req.user.userId));
    if (!u || !(u.routeAccess || []).includes('Admin')) {
      return res.status(403).json({ success: false, message: 'Admin access required' });
    }
    req.adminUser = u;
    next();
  } catch {
    res.status(500).json({ success: false, message: 'Error checking admin access' });
  }
};

// ─── data loading ────────────────────────────────────────────────────────────
const loadConfig = async () => {
  let cfg = await readJson(FILES.config, null);
  if (!cfg || !MONTH_RE.test(cfg.startMonth || '')) {
    // First run: start tracking from last month, whose salary is paid on the 10th
    cfg = { startMonth: addMonths(istToday().slice(0, 7), -1), createdAt: new Date().toISOString() };
    await writeJson(FILES.config, cfg);
  }
  return cfg;
};

/** Everything the calculations need, read once per API call. */
const loadAll = async () => {
  const [cfg, profiles, accounts, requests, settlements, calculations, records, attSettings, users] = await Promise.all([
    loadConfig(),
    readJson(FILES.profiles, {}),
    readJson(FILES.accounts, []),
    readJson(FILES.requests, []),
    readJson(FILES.settlements, []),
    readJson(FILES.calculations, []),
    readRecords(),
    readJson(FILES.attSettings, {}),
    readJson(FILES.users, []),
  ]);
  return { cfg, profiles, accounts, requests, settlements, calculations, records, attSettings, users, today: istToday() };
};

/**
 * Monthly salary for a user: whichever is newer of the amount admin set on the
 * Salary tab and the amount used in the latest Calculate Salary.
 */
const monthlySalaryOf = (d, userId) => {
  const p = d.profiles[String(userId)];
  const calcs = d.calculations
    .filter(c => Number(c.userId) === Number(userId) && Number(c.monthlySalary) > 0)
    .sort((a, b) => String(b.calculatedAt).localeCompare(String(a.calculatedAt)));
  const c = calcs[0];
  if (p && Number(p.monthlySalary) > 0) {
    if (!c || String(p.updatedAt || '') >= String(c.calculatedAt || '')) return Number(p.monthlySalary);
  }
  return c ? Number(c.monthlySalary) : 0;
};

const weeklyOffOf = (d, userId) => {
  const u = d.attSettings && d.attSettings.users && d.attSettings.users[String(userId)];
  return Array.isArray(u && u.weeklyOffDays) ? u.weeklyOffDays : [];
};

/** date → best status that day (present > half_day > absent) for one user. */
const dayStatusOf = (d, userId) => {
  const rank = { present: 3, half_day: 2, absent: 1 };
  const map = new Map();
  for (const r of d.records) {
    if (Number(r.userId) !== Number(userId) || !r.date) continue;
    const day = String(r.date).slice(0, 10);
    const cur = map.get(day);
    if (!cur || (rank[r.status] || 0) > (rank[cur] || 0)) map.set(day, r.status);
  }
  return map;
};

const isSettled = (s) => s && (s.status === 'paid' || s.status === 'processing');
const settlementOf = (d, userId, ym) =>
  d.settlements.find(s => Number(s.userId) === Number(userId) && s.month === ym);

/** Advances paid (or being paid) out of a month's salary. */
const takenFrom = (d, userId, ym, excludeRequestId) =>
  d.requests
    .filter(r => Number(r.userId) === Number(userId) && r.id !== excludeRequestId && (r.status === 'paid' || r.status === 'processing'))
    .reduce((s, r) => s + (r.allocations || []).filter(a => a.month === ym).reduce((t, a) => t + a.amount, 0), 0);

/** Earnings of one month up to today (or the whole month once it is over). */
const computeMonth = (d, userId, ym, statusMap, monthly, offs) => {
  const dim = daysIn(ym);
  const daily = monthly / dim;
  const end = lastDay(ym);
  const upTo = d.today < end ? d.today : end;
  const complete = d.today > end;
  let present = 0;
  let half = 0;
  let absent = 0;
  let unmarked = 0;
  let offDays = 0;
  for (let day = `${ym}-01`; day <= upTo; day = addDays(day, 1)) {
    const st = statusMap.get(day);
    const isOff = offs.includes(dow(day));
    if (isOff) offDays++; // every weekly off, worked or not
    if (st === 'present') present++;
    else if (st === 'half_day') half++;
    else if (isOff) continue;
    else if (st === 'absent') absent++;
    else unmarked++;
  }
  // A weekly off is paid only if every working day of that Mon–Sun week (inside
  // this month, up to today) was a full present day. Same rule as Calculate Salary.
  let offPaid = 0;
  const paidOffs = new Set();
  for (let day = `${ym}-01`; day <= upTo; day = addDays(day, 1)) {
    const w = dow(day);
    if (!offs.includes(w)) continue;
    const weekStart = addDays(day, -((w + 6) % 7));
    let hasWorking = false;
    let allPresent = true;
    for (let i = 0; i < 7; i++) {
      const x = addDays(weekStart, i);
      if (x.slice(0, 7) !== ym || x > upTo || offs.includes(dow(x))) continue;
      hasWorking = true;
      if (statusMap.get(x) !== 'present') { allPresent = false; break; }
    }
    if (hasWorking && allPresent) { offPaid++; paidOffs.add(day); }
  }
  // One letter per day for the calendar: P present, H half day, A absent,
  // - not marked, W paid weekly off, O unpaid weekly off, . not yet
  let days = '';
  for (let day = `${ym}-01`; day <= end; day = addDays(day, 1)) {
    const st = statusMap.get(day);
    if (day > upTo) days += '.';
    else if (st === 'present') days += 'P';
    else if (st === 'half_day') days += 'H';
    else if (offs.includes(dow(day))) days += paidOffs.has(day) ? 'W' : 'O';
    else if (st === 'absent') days += 'A';
    else days += '-';
  }
  const working = (present + half * 0.5) * daily;
  const offAmount = offPaid * daily;
  // A finished month uses the admin's Calculate Salary result when there is one
  // (it includes additions / deductions)
  const calc = complete
    ? d.calculations.find(c => Number(c.userId) === Number(userId) && c.month === ym)
    : null;
  const gross = calc && calc.salary
    ? Number(calc.salary.finalSalary ?? calc.salary.totalEarnedSalary) || 0
    : working + offAmount;
  return {
    month: ym, complete, upTo, dueDate: dueDate(ym), daysInMonth: dim,
    daily: round2(daily), presentDays: present, halfDays: half, weeklyOffPaidDays: offPaid,
    working: round2(working), offAmount: round2(offAmount), gross: round2(gross), fromCalculation: !!calc,
    monthlySalary: round2(monthly), days, absentDays: absent, unmarkedDays: unmarked, weeklyOffDays: offDays,
    calculation: calc && calc.salary ? {
      monthlySalary: Number(calc.monthlySalary) || 0,
      dailySalary: Number(calc.dailySalary) || 0,
      presentDays: (calc.attendance && calc.attendance.presentDays) || 0,
      halfDays: (calc.attendance && calc.attendance.halfDays) || 0,
      absentDays: (calc.attendance && calc.attendance.absentDays) || 0,
      weeklyOffPaidDays: (calc.weeklyOff && calc.weeklyOff.paidDays) || 0,
      weeklyOffUnpaidDays: (calc.weeklyOff && calc.weeklyOff.unpaidDays) || 0,
      presentDaysSalary: Number(calc.salary.presentDaysSalary) || 0,
      halfDaysSalary: Number(calc.salary.halfDaysSalary) || 0,
      weeklyOffPaidAmount: Number(calc.salary.weeklyOffPaidAmount) || 0,
      totalEarnedSalary: Number(calc.salary.totalEarnedSalary) || 0,
      additions: (calc.additions || []).map(a => ({ description: a.description, amount: Number(a.amount) || 0 })),
      deductions: (calc.deductions || []).map(a => ({ description: a.description, amount: Number(a.amount) || 0 })),
      finalSalary: Number(calc.salary.finalSalary ?? calc.salary.totalEarnedSalary) || 0,
      calculatedAt: calc.calculatedAt || null,
    } : null,
  };
};

/**
 * Salary position of one user: unpaid months, hold, pending and what can be
 * requested now. excludeRequestId leaves one request out (used when paying it).
 */
const summarize = (d, userId, excludeRequestId) => {
  const monthly = monthlySalaryOf(d, userId);
  const offs = weeklyOffOf(d, userId);
  const current = d.today.slice(0, 7);
  const statusMap = dayStatusOf(d, userId);
  const months = [];
  if (monthly > 0) {
    for (let ym = d.cfg.startMonth; ym <= current; ym = addMonths(ym, 1)) {
      if (isSettled(settlementOf(d, userId, ym))) continue;
      const m = computeMonth(d, userId, ym, statusMap, monthly, offs);
      m.taken = round2(takenFrom(d, userId, ym, excludeRequestId));
      m.requestable = round2(Math.max(0, m.working - m.taken));
      m.settlementDue = round2(m.gross - m.taken);
      const s = settlementOf(d, userId, ym);
      m.settlementStatus = s ? s.status : null; // 'failed' when the last attempt bounced
      months.push(m);
    }
  }
  const hold = monthly > 0 ? round2(HOLD_DAYS * (monthly / daysIn(current))) : 0;
  const pending = d.requests
    .filter(r => Number(r.userId) === Number(userId) && r.status === 'pending' && r.id !== excludeRequestId)
    .reduce((s, r) => s + r.amount, 0);
  const requestable = months.reduce((s, m) => s + m.requestable, 0);
  const available = Math.max(0, Math.floor(requestable - hold - pending));
  return {
    configured: monthly > 0, monthlySalary: monthly, holdDays: HOLD_DAYS,
    dailyRate: monthly > 0 ? round2(monthly / daysIn(current)) : 0,
    months, hold, pending: round2(pending), requestable: round2(requestable), available,
  };
};

/** Split an amount over unpaid months, oldest first. */
const allocate = (summary, amount) => {
  const out = [];
  let left = amount;
  for (const m of summary.months) {
    if (left <= 0) break;
    const take = Math.min(left, m.requestable);
    if (take > 0) { out.push({ month: m.month, amount: round2(take) }); left = round2(left - take); }
  }
  if (left > 0 && out.length) out[out.length - 1].amount = round2(out[out.length - 1].amount + left);
  return out;
};

const userName = (d, userId) => {
  const u = d.users.find(x => Number(x.id) === Number(userId));
  return u ? u.name : `User ${userId}`;
};

const publicAccount = (a, full = false) => ({
  id: a.id, userId: a.userId,
  accountNumber: full ? a.accountNumber : maskAccount(a.accountNumber),
  last4: String(a.accountNumber).slice(-4),
  holderName: a.holderName, mobile: a.mobile, ifsc: a.ifsc, upiId: a.upiId || '',
  bankName: a.bankName || '', branch: a.branch || '',
  verified: !!a.verified, verifiedAt: a.verifiedAt || null, createdAt: a.createdAt,
});

const activeAccounts = (d, userId) =>
  d.accounts.filter(a => Number(a.userId) === Number(userId) && !a.deleted);

const notifyUser = (userId, title, message) =>
  sendNotificationToUsers([userId], { title, message, data: { url: '/attendance/history' } }, 'attendance-leave').catch(() => {});

// ─── IFSC lookup (public Razorpay IFSC directory) ────────────────────────────
const IFSC_RE = /^[A-Z]{4}0[A-Z0-9]{6}$/;
const lookupIfsc = async (code) => {
  try {
    const ctrl = new AbortController();
    const t = setTimeout(() => ctrl.abort(), 5000);
    const r = await fetch(`https://ifsc.razorpay.com/${code}`, { signal: ctrl.signal });
    clearTimeout(t);
    if (r.status === 404) return { valid: false };
    if (!r.ok) return null; // lookup service down: don't block the user
    const j = await r.json();
    return { valid: true, bankName: j.BANK || '', branch: j.BRANCH || '', city: j.CITY || '' };
  } catch {
    return null;
  }
};

router.get('/api/salary/ifsc/:code', verifyToken, async (req, res) => {
  const code = String(req.params.code || '').toUpperCase();
  if (!IFSC_RE.test(code)) return res.json({ success: true, valid: false });
  const r = await lookupIfsc(code);
  res.json({ success: true, ...(r || { valid: null }) });
});

// ─── staff ───────────────────────────────────────────────────────────────────
/** Full detail of one month for the breakdown popup (paid months included). */
const monthDetail = (d, userId, ym) => {
  const calc = d.calculations.find(c => Number(c.userId) === Number(userId) && c.month === ym);
  const monthly = calc && Number(calc.monthlySalary) > 0 ? Number(calc.monthlySalary) : monthlySalaryOf(d, userId);
  if (!(monthly > 0)) return null;
  const m = computeMonth(d, userId, ym, dayStatusOf(d, userId), monthly, weeklyOffOf(d, userId));
  m.taken = round2(takenFrom(d, userId, ym));
  m.settlementDue = round2(m.gross - m.taken);
  const s = settlementOf(d, userId, ym);
  m.settlementStatus = s ? s.status : null;
  m.requestable = round2(Math.max(0, m.working - m.taken));
  const settlement = s ? { status: s.status, amount: s.amount, gross: s.gross, advances: s.advances, paidAt: s.paidAt || null, mode: s.mode || '', utr: s.utr || '' } : null;
  // a paid month keeps the figures it was paid with
  if (s && s.status === 'paid') { m.gross = s.gross; m.taken = s.advances; m.settlementDue = s.amount; }
  return { userId: Number(userId), userName: userName(d, userId), month: m, settlement };
};

const validMonth = (d, ym) => /^\d{4}-(0[1-9]|1[0-2])$/.test(ym) && ym <= d.today.slice(0, 7);

router.get('/api/salary/my/month/:ym', verifyToken, async (req, res) => {
  try {
    const d = await loadAll();
    if (!validMonth(d, req.params.ym)) return res.status(400).json({ success: false, message: 'Invalid month' });
    const detail = monthDetail(d, Number(req.user.userId), req.params.ym);
    if (!detail) return res.status(404).json({ success: false, message: 'Salary not set up' });
    res.json({ success: true, ...detail });
  } catch (e) {
    console.error('salary month failed:', e);
    res.status(500).json({ success: false, message: 'Failed to load month' });
  }
});

router.get('/api/salary/admin/month/:userId/:ym', verifyToken, requireAdmin, async (req, res) => {
  try {
    const d = await loadAll();
    if (!validMonth(d, req.params.ym)) return res.status(400).json({ success: false, message: 'Invalid month' });
    const detail = monthDetail(d, Number(req.params.userId), req.params.ym);
    if (!detail) return res.status(404).json({ success: false, message: 'Salary not set up' });
    res.json({ success: true, ...detail });
  } catch (e) {
    console.error('salary admin month failed:', e);
    res.status(500).json({ success: false, message: 'Failed to load month' });
  }
});

router.get('/api/salary/my', verifyToken, async (req, res) => {
  try {
    const d = await loadAll();
    const userId = Number(req.user.userId);
    const summary = summarize(d, userId);
    const requests = d.requests
      .filter(r => Number(r.userId) === userId)
      .sort((a, b) => b.createdAt.localeCompare(a.createdAt))
      .slice(0, 50)
      .map(r => ({ ...r, payoutId: undefined, accountLast4: (d.accounts.find(a => a.id === r.accountId) || {}).accountNumber?.slice(-4) || '' }));
    const settlements = d.settlements
      .filter(s => Number(s.userId) === userId && s.status !== 'undone')
      .sort((a, b) => b.month.localeCompare(a.month))
      .map(s => ({ ...s, payoutId: undefined }));
    res.json({
      success: true,
      today: d.today,
      summary,
      requests,
      settlements,
      accounts: activeAccounts(d, userId).map(a => publicAccount(a)),
    });
  } catch (e) {
    console.error('salary/my failed:', e);
    res.status(500).json({ success: false, message: 'Failed to load salary' });
  }
});

router.post('/api/salary/accounts', verifyToken, async (req, res) => {
  try {
    const userId = Number(req.user.userId);
    const b = req.body || {};
    const accountNumber = String(b.accountNumber || '').replace(/\s/g, '');
    const holderName = String(b.holderName || '').trim().replace(/\s+/g, ' ');
    const mobile = String(b.mobile || '').replace(/\D/g, '').slice(-10);
    const ifsc = String(b.ifsc || '').trim().toUpperCase();
    const upiId = String(b.upiId || '').trim();
    if (!/^\d{9,18}$/.test(accountNumber)) return res.status(400).json({ success: false, message: 'Account number must be 9 to 18 digits' });
    if (holderName.length < 2 || holderName.length > 60) return res.status(400).json({ success: false, message: 'Enter the account holder name' });
    if (!/^[6-9]\d{9}$/.test(mobile)) return res.status(400).json({ success: false, message: 'Enter a valid 10-digit mobile number' });
    if (!IFSC_RE.test(ifsc)) return res.status(400).json({ success: false, message: 'Enter a valid IFSC code' });
    if (upiId && !/^[\w.-]{2,}@[a-zA-Z][\w.-]*$/.test(upiId)) return res.status(400).json({ success: false, message: 'Enter a valid UPI ID' });

    const lookup = await lookupIfsc(ifsc);
    if (lookup && lookup.valid === false) return res.status(400).json({ success: false, message: 'IFSC code not found' });

    const account = await withLock(async () => {
      const accounts = await readJson(FILES.accounts, []);
      const mine = accounts.filter(a => Number(a.userId) === userId && !a.deleted);
      if (mine.length >= MAX_ACCOUNTS) throw Object.assign(new Error(`You can save up to ${MAX_ACCOUNTS} accounts`), { status: 400 });
      if (mine.some(a => a.accountNumber === accountNumber && a.ifsc === ifsc)) throw Object.assign(new Error('This account is already saved'), { status: 400 });
      const a = {
        id: newId('acc'), userId, accountNumber, holderName, mobile, ifsc, upiId,
        bankName: lookup ? lookup.bankName : '', branch: lookup ? lookup.branch : '',
        verified: false, createdAt: new Date().toISOString(),
      };
      accounts.push(a);
      await writeJson(FILES.accounts, accounts);
      return a;
    });
    res.json({ success: true, account: publicAccount(account) });
  } catch (e) {
    if (e.status) return res.status(e.status).json({ success: false, message: e.message });
    console.error('add account failed:', e);
    res.status(500).json({ success: false, message: 'Failed to save account' });
  }
});

router.delete('/api/salary/accounts/:id', verifyToken, async (req, res) => {
  try {
    const userId = Number(req.user.userId);
    await withLock(async () => {
      const [accounts, requests] = await Promise.all([readJson(FILES.accounts, []), readJson(FILES.requests, [])]);
      const a = accounts.find(x => x.id === req.params.id && Number(x.userId) === userId && !x.deleted);
      if (!a) throw Object.assign(new Error('Account not found'), { status: 404 });
      if (requests.some(r => r.accountId === a.id && ['pending', 'processing'].includes(r.status))) {
        throw Object.assign(new Error('A payment to this account is still in progress'), { status: 400 });
      }
      a.deleted = true; // keep it so past payments still show where money went
      a.deletedAt = new Date().toISOString();
      await writeJson(FILES.accounts, accounts);
    });
    res.json({ success: true });
  } catch (e) {
    if (e.status) return res.status(e.status).json({ success: false, message: e.message });
    res.status(500).json({ success: false, message: 'Failed to remove account' });
  }
});

router.post('/api/salary/requests', verifyToken, async (req, res) => {
  try {
    const userId = Number(req.user.userId);
    const amount = Number((req.body || {}).amount);
    const accountId = String((req.body || {}).accountId || '');
    const note = String((req.body || {}).note || '').trim().slice(0, 200);
    if (!Number.isInteger(amount) || amount < 1) return res.status(400).json({ success: false, message: 'Enter an amount in whole rupees' });

    const request = await withLock(async () => {
      const d = await loadAll();
      const summary = summarize(d, userId);
      if (!summary.configured) throw Object.assign(new Error('Your salary is not set up yet. Ask admin.'), { status: 400 });
      if (d.requests.some(r => Number(r.userId) === userId && ['pending', 'processing'].includes(r.status))) {
        throw Object.assign(new Error('You already have a request in progress'), { status: 400 });
      }
      if (amount > summary.available) {
        throw Object.assign(new Error(`You can request up to ₹${summary.available}`), { status: 400, available: summary.available });
      }
      const account = activeAccounts(d, userId).find(a => a.id === accountId);
      if (!account) throw Object.assign(new Error('Choose a bank account'), { status: 400 });
      const r = {
        id: newId('sreq'), userId, userName: userName(d, userId), amount, accountId, note,
        status: 'pending', createdAt: new Date().toISOString(), allocations: [], attempts: 0,
      };
      d.requests.push(r);
      await writeJson(FILES.requests, d.requests);
      return r;
    });

    sendNotificationToAdmins({
      title: 'Salary payment request',
      message: `${request.userName} asked for ₹${request.amount}`,
      data: { url: '/admin/attendance' },
    }).catch(() => {});
    res.json({ success: true, request });
  } catch (e) {
    if (e.status) return res.status(e.status).json({ success: false, message: e.message, available: e.available });
    console.error('salary request failed:', e);
    res.status(500).json({ success: false, message: 'Failed to send request' });
  }
});

router.post('/api/salary/requests/:id/cancel', verifyToken, async (req, res) => {
  try {
    const userId = Number(req.user.userId);
    await withLock(async () => {
      const requests = await readJson(FILES.requests, []);
      const r = requests.find(x => x.id === req.params.id && Number(x.userId) === userId);
      if (!r) throw Object.assign(new Error('Request not found'), { status: 404 });
      if (r.status !== 'pending') throw Object.assign(new Error('Only a waiting request can be cancelled'), { status: 400 });
      r.status = 'cancelled';
      r.decidedAt = new Date().toISOString();
      await writeJson(FILES.requests, requests);
    });
    res.json({ success: true });
  } catch (e) {
    if (e.status) return res.status(e.status).json({ success: false, message: e.message });
    res.status(500).json({ success: false, message: 'Failed to cancel request' });
  }
});

// ─── admin ───────────────────────────────────────────────────────────────────
router.get('/api/salary/admin/overview', verifyToken, requireAdmin, async (req, res) => {
  try {
    const d = await loadAll();
    const staff = d.users.map(u => {
      const s = summarize(d, u.id);
      const accounts = activeAccounts(d, u.id).map(a => publicAccount(a, true));
      return {
        userId: u.id, name: u.name,
        isAdmin: (u.routeAccess || []).includes('Admin'),
        monthlySalary: s.monthlySalary, available: s.available, hold: s.hold, dailyRate: s.dailyRate,
        months: s.months, accounts,
      };
    });
    const byId = new Map(staff.map(s => [Number(s.userId), s]));
    const requests = d.requests
      .slice()
      .sort((a, b) => b.createdAt.localeCompare(a.createdAt))
      .slice(0, 300)
      .map(r => {
        const out = { ...r, account: (() => { const a = d.accounts.find(x => x.id === r.accountId); return a ? publicAccount(a, true) : null; })() };
        if (r.status === 'pending' || r.status === 'failed') {
          out.limitNow = summarize(d, r.userId, r.id).available;
          const st = byId.get(Number(r.userId));
          out.earnedWorking = st ? round2(st.months.reduce((t, m) => t + m.working, 0)) : 0;
          out.takenUnpaid = st ? round2(st.months.reduce((t, m) => t + m.taken, 0)) : 0;
        }
        return out;
      });
    // Finished months not yet paid = monthly settlements due on the 10th
    const due = [];
    for (const s of staff) {
      for (const m of s.months) {
        if (!m.complete) continue;
        if (m.gross === 0 && m.taken === 0) continue; // no attendance and no advances: nothing to show
        const acc = s.accounts.find(a => a.verified) || s.accounts[0] || null;
        due.push({
          userId: s.userId, userName: s.name, month: m.month, dueDate: m.dueDate,
          gross: m.gross, advances: m.taken, amount: round2(Math.max(0, m.settlementDue)),
          negative: m.settlementDue < 0, fromCalculation: m.fromCalculation,
          lastAttemptFailed: m.settlementStatus === 'failed', account: acc,
        });
      }
    }
    const settlements = d.settlements
      .filter(s => s.status !== 'undone')
      .sort((a, b) => String(b.createdAt).localeCompare(String(a.createdAt)))
      .slice(0, 200);
    res.json({ success: true, today: d.today, startMonth: d.cfg.startMonth, payout: payouts.info(), staff, requests, due, settlements });
  } catch (e) {
    console.error('salary overview failed:', e);
    res.status(500).json({ success: false, message: 'Failed to load salary overview' });
  }
});

router.put('/api/salary/admin/profiles/:userId', verifyToken, requireAdmin, async (req, res) => {
  try {
    const userId = Number(req.params.userId);
    const monthlySalary = Number((req.body || {}).monthlySalary);
    if (!Number.isFinite(monthlySalary) || monthlySalary < 0 || monthlySalary > 10000000) {
      return res.status(400).json({ success: false, message: 'Enter a valid monthly salary' });
    }
    await withLock(async () => {
      const profiles = await readJson(FILES.profiles, {});
      profiles[String(userId)] = { monthlySalary: round2(monthlySalary), updatedAt: new Date().toISOString(), updatedBy: Number(req.user.userId) };
      await writeJson(FILES.profiles, profiles);
    });
    res.json({ success: true });
  } catch (e) {
    res.status(500).json({ success: false, message: 'Failed to save salary' });
  }
});

router.post('/api/salary/admin/accounts/:id/verify', verifyToken, requireAdmin, async (req, res) => {
  try {
    await withLock(async () => {
      const accounts = await readJson(FILES.accounts, []);
      const a = accounts.find(x => x.id === req.params.id && !x.deleted);
      if (!a) throw Object.assign(new Error('Account not found'), { status: 404 });
      a.verified = true;
      a.verifiedAt = new Date().toISOString();
      a.verifiedBy = Number(req.user.userId);
      await writeJson(FILES.accounts, accounts);
    });
    res.json({ success: true });
  } catch (e) {
    if (e.status) return res.status(e.status).json({ success: false, message: e.message });
    res.status(500).json({ success: false, message: 'Failed to verify account' });
  }
});

router.post('/api/salary/admin/requests/:id/reject', verifyToken, requireAdmin, async (req, res) => {
  try {
    const reason = String((req.body || {}).reason || '').trim().slice(0, 200);
    const r = await withLock(async () => {
      const requests = await readJson(FILES.requests, []);
      const x = requests.find(y => y.id === req.params.id);
      if (!x) throw Object.assign(new Error('Request not found'), { status: 404 });
      if (!['pending', 'failed'].includes(x.status)) throw Object.assign(new Error('This request is already handled'), { status: 400 });
      x.status = 'rejected';
      x.reason = reason;
      x.allocations = [];
      x.decidedAt = new Date().toISOString();
      x.decidedBy = Number(req.user.userId);
      await writeJson(FILES.requests, requests);
      return x;
    });
    notifyUser(r.userId, 'Salary request rejected', `Your request for ₹${r.amount} was rejected${reason ? `: ${reason}` : ''}`);
    res.json({ success: true });
  } catch (e) {
    if (e.status) return res.status(e.status).json({ success: false, message: e.message });
    res.status(500).json({ success: false, message: 'Failed to reject request' });
  }
});

// Undo a payment that was marked paid by hand (cash / bank / UPI entered by
// admin). RazorpayX payouts can't be undone here: that money has left the account.
const isManualPaid = (x) => x.status === 'paid' && !x.payoutId;
const undoEntry = (x, req, reason) => ({
  undoneAt: new Date().toISOString(), undoneBy: Number(req.user.userId),
  undoneByName: req.adminUser ? req.adminUser.name : '', reason,
  was: { amount: x.paidAmount ?? x.amount, mode: x.mode, utr: x.utr, paidAt: x.paidAt },
});

router.post('/api/salary/admin/settlements/:id/undo', verifyToken, requireAdmin, async (req, res) => {
  try {
    const reason = String((req.body || {}).reason || '').trim().slice(0, 200);
    const s = await withLock(async () => {
      const settlements = await readJson(FILES.settlements, []);
      const x = settlements.find(y => y.id === req.params.id);
      if (!x) throw Object.assign(new Error('Payment not found'), { status: 404 });
      if (!isManualPaid(x)) throw Object.assign(new Error('Only payments marked paid by hand can be undone'), { status: 400 });
      x.undoHistory = [...(x.undoHistory || []), undoEntry(x, req, reason)];
      Object.assign(x, { status: 'undone', mode: undefined, utr: undefined, paidAt: undefined });
      await writeJson(FILES.settlements, settlements);
      return x;
    });
    res.json({ success: true, settlement: s });
  } catch (e) {
    if (e.status) return res.status(e.status).json({ success: false, message: e.message });
    res.status(500).json({ success: false, message: 'Failed to undo payment' });
  }
});

router.post('/api/salary/admin/requests/:id/undo', verifyToken, requireAdmin, async (req, res) => {
  try {
    const reason = String((req.body || {}).reason || '').trim().slice(0, 200);
    const r = await withLock(async () => {
      const [requests, settlements] = await Promise.all([readJson(FILES.requests, []), readJson(FILES.settlements, [])]);
      const x = requests.find(y => y.id === req.params.id);
      if (!x) throw Object.assign(new Error('Request not found'), { status: 404 });
      if (!isManualPaid(x)) throw Object.assign(new Error('Only payments marked paid by hand can be undone'), { status: 400 });
      // the advance was already subtracted in a month that has been paid since
      const locked = (x.allocations || []).map(a => a.month).find(ym =>
        settlements.some(st => Number(st.userId) === Number(x.userId) && st.month === ym && isSettled(st)));
      if (locked) throw Object.assign(new Error(`Undo the ${locked} monthly salary payment first`), { status: 400 });
      x.undoHistory = [...(x.undoHistory || []), undoEntry(x, req, reason)];
      Object.assign(x, { status: 'pending', allocations: [], paidAmount: undefined, mode: undefined, utr: undefined, paidAt: undefined, decidedAt: undefined, decidedBy: undefined, decidedByName: undefined });
      await writeJson(FILES.requests, requests);
      return x;
    });
    res.json({ success: true, request: r });
  } catch (e) {
    if (e.status) return res.status(e.status).json({ success: false, message: e.message });
    res.status(500).json({ success: false, message: 'Failed to undo payment' });
  }
});

const MANUAL_MODES = ['bank', 'upi', 'cash'];
const readManual = (body) => {
  const mode = String(body.mode || '').toLowerCase();
  const utr = String(body.utr || '').trim().slice(0, 40);
  if (!MANUAL_MODES.includes(mode)) throw Object.assign(new Error('Choose how it was paid'), { status: 400 });
  if (mode !== 'cash' && utr.length < 4) throw Object.assign(new Error('Enter the UTR / reference number'), { status: 400 });
  return { mode, utr };
};

/** Apply a provider result to a request or settlement record. */
const applyPayoutResult = (rec, result) => {
  rec.status = result.status;
  rec.payoutId = result.payoutId || rec.payoutId;
  rec.payoutStatus = result.rawStatus;
  if (result.utr) rec.utr = result.utr;
  rec.mode = (result.mode || 'IMPS').toLowerCase();
  if (result.status === 'paid' && !rec.paidAt) rec.paidAt = new Date().toISOString();
  if (result.status === 'failed') rec.failureReason = result.failureReason || 'Payment failed';
};

router.post('/api/salary/admin/requests/:id/pay', verifyToken, requireAdmin, async (req, res) => {
  try {
    const body = req.body || {};
    const automatic = payouts.isAutomatic();
    const result = await withLock(async () => {
      const d = await loadAll();
      const r = d.requests.find(x => x.id === req.params.id);
      if (!r) throw Object.assign(new Error('Request not found'), { status: 404 });
      if (!['pending', 'failed'].includes(r.status)) throw Object.assign(new Error('This request is already handled'), { status: 400 });

      const summary = summarize(d, r.userId, r.id);
      const amount = body.amount === undefined ? r.amount : Number(body.amount);
      if (!Number.isInteger(amount) || amount < 1) throw Object.assign(new Error('Enter an amount in whole rupees'), { status: 400 });
      if (amount > r.amount) throw Object.assign(new Error(`Can't pay more than the ₹${r.amount} requested`), { status: 400 });
      if (amount > summary.available) {
        throw Object.assign(new Error(`Limit is now ₹${summary.available}`), { status: 400, limit: summary.available });
      }
      const account = d.accounts.find(a => a.id === r.accountId && !a.deleted);
      if (!account) throw Object.assign(new Error('The bank account on this request was removed'), { status: 400 });
      const manual = automatic ? null : readManual(body);

      const prevStatus = r.status;
      r.paidAmount = amount;
      r.allocations = allocate(summary, amount);
      r.decidedAt = new Date().toISOString();
      r.decidedBy = Number(req.user.userId);
      r.decidedByName = req.adminUser ? req.adminUser.name : '';
      r.failureReason = undefined;
      // Paying to an account means admin has checked it
      if (!account.verified) {
        account.verified = true;
        account.verifiedAt = r.decidedAt;
        account.verifiedBy = r.decidedBy;
      }

      if (manual) {
        r.status = 'paid';
        r.mode = manual.mode;
        r.utr = manual.utr;
        r.paidAt = new Date().toISOString();
      } else {
        r.attempts = (r.attempts || 0) + 1;
        r.status = 'processing';
        await writeJson(FILES.requests, d.requests); // reserve before sending money
        try {
          const out = await payouts.createPayout({
            referenceId: `${r.id}_${r.attempts}`,
            amount,
            account,
            user: { id: r.userId, name: r.userName },
            narration: `Salary advance ${r.userName}`,
          });
          account.rzpFundAccountId = out.fundAccountId;
          applyPayoutResult(r, out);
        } catch (err) {
          r.status = prevStatus;
          r.allocations = [];
          r.failureReason = err.message;
          await writeJson(FILES.requests, d.requests);
          await writeJson(FILES.accounts, d.accounts);
          throw Object.assign(new Error(`Payout failed: ${err.message}`), { status: 502 });
        }
      }
      await writeJson(FILES.requests, d.requests);
      await writeJson(FILES.accounts, d.accounts);
      return r;
    });

    if (result.status === 'paid') notifyUser(result.userId, 'Salary paid', `₹${result.paidAmount} sent${result.utr ? ` · UTR ${result.utr}` : ''}`);
    else if (result.status === 'failed') notifyUser(result.userId, 'Salary payment failed', result.failureReason || 'Payment failed');
    res.json({ success: true, request: result });
  } catch (e) {
    if (e.status) return res.status(e.status).json({ success: false, message: e.message, limit: e.limit });
    console.error('pay request failed:', e);
    res.status(500).json({ success: false, message: 'Failed to pay' });
  }
});

/** Pay one finished month (final salary − advances). Runs inside the lock. */
const paySettlement = async (d, adminReq, userId, month, manualBody) => {
  const summary = summarize(d, userId);
  const m = summary.months.find(x => x.month === month);
  if (!m) throw Object.assign(new Error('This month is already paid or not tracked'), { status: 400 });
  if (!m.complete) throw Object.assign(new Error('This month is not over yet'), { status: 400 });
  const amount = round2(Math.max(0, m.settlementDue));
  const accounts = activeAccounts(d, userId);
  const account = accounts.find(a => a.verified) || accounts[0] || null;

  let s = settlementOf(d, userId, month);
  if (!s) {
    s = { id: newId('sset'), userId: Number(userId), userName: userName(d, userId), month, createdAt: new Date().toISOString(), attempts: 0 };
    d.settlements.push(s);
  }
  Object.assign(s, {
    gross: m.gross, advances: m.taken, amount, dueDate: m.dueDate,
    accountId: account ? account.id : null,
    accountLast4: account ? String(account.accountNumber).slice(-4) : '',
    paidBy: Number(adminReq.user.userId), paidByName: adminReq.adminUser ? adminReq.adminUser.name : '',
    failureReason: undefined,
  });

  if (amount === 0) {
    Object.assign(s, { status: 'paid', mode: 'none', utr: '', paidAt: new Date().toISOString() });
  } else if (manualBody) {
    const manual = readManual(manualBody);
    Object.assign(s, { status: 'paid', mode: manual.mode, utr: manual.utr, paidAt: new Date().toISOString() });
  } else {
    if (!account) throw Object.assign(new Error(`${s.userName} has no bank account`), { status: 400 });
    s.attempts = (s.attempts || 0) + 1;
    s.status = 'processing';
    await writeJson(FILES.settlements, d.settlements);
    try {
      const out = await payouts.createPayout({
        referenceId: `${s.id}_${s.attempts}`,
        amount,
        account,
        user: { id: userId, name: s.userName },
        narration: `Salary ${month} ${s.userName}`,
      });
      account.rzpFundAccountId = out.fundAccountId;
      if (!account.verified) Object.assign(account, { verified: true, verifiedAt: new Date().toISOString(), verifiedBy: Number(adminReq.user.userId) });
      applyPayoutResult(s, out);
    } catch (err) {
      s.status = 'failed';
      s.failureReason = err.message;
    }
  }
  await writeJson(FILES.settlements, d.settlements);
  await writeJson(FILES.accounts, d.accounts);
  return s;
};

router.post('/api/salary/admin/settlements/pay', verifyToken, requireAdmin, async (req, res) => {
  try {
    const { userId, month } = req.body || {};
    if (!MONTH_RE.test(String(month || ''))) return res.status(400).json({ success: false, message: 'Invalid month' });
    const automatic = payouts.isAutomatic();
    const s = await withLock(async () => {
      const d = await loadAll();
      return paySettlement(d, req, Number(userId), month, automatic ? null : (req.body || {}));
    });
    if (s.status === 'paid' && s.amount > 0) notifyUser(s.userId, 'Salary paid', `${s.month} salary ₹${s.amount} paid${s.utr ? ` · UTR ${s.utr}` : ''}`);
    if (s.status === 'failed') return res.status(502).json({ success: false, message: `Payout failed: ${s.failureReason}`, settlement: s });
    res.json({ success: true, settlement: s });
  } catch (e) {
    if (e.status) return res.status(e.status).json({ success: false, message: e.message });
    console.error('pay settlement failed:', e);
    res.status(500).json({ success: false, message: 'Failed to pay salary' });
  }
});

// Pay every due settlement of finished months in one go (automatic payouts only)
router.post('/api/salary/admin/settlements/pay-all', verifyToken, requireAdmin, async (req, res) => {
  try {
    if (!payouts.isAutomatic()) return res.status(400).json({ success: false, message: 'Pay all needs automatic payouts' });
    const results = await withLock(async () => {
      const d = await loadAll();
      const out = [];
      for (const u of d.users) {
        const months = summarize(d, u.id).months.filter(m => m.complete);
        for (const m of months) {
          try {
            const s = await paySettlement(d, req, u.id, m.month, null);
            out.push({ userId: u.id, userName: u.name, month: m.month, status: s.status, amount: s.amount, reason: s.failureReason || '' });
          } catch (err) {
            out.push({ userId: u.id, userName: u.name, month: m.month, status: 'skipped', reason: err.message });
          }
        }
      }
      return out;
    });
    results.filter(r => r.status === 'paid' && r.amount > 0).forEach(r => notifyUser(r.userId, 'Salary paid', `${r.month} salary ₹${r.amount} paid`));
    res.json({ success: true, results });
  } catch (e) {
    console.error('pay all failed:', e);
    res.status(500).json({ success: false, message: 'Failed to pay salaries' });
  }
});

/** Update a request / settlement from the payout provider. */
const applyProviderUpdate = async (update) => {
  return withLock(async () => {
    const [requests, settlements] = await Promise.all([readJson(FILES.requests, []), readJson(FILES.settlements, [])]);
    const r = requests.find(x => x.payoutId === update.payoutId);
    const s = !r && settlements.find(x => x.payoutId === update.payoutId);
    const rec = r || s;
    if (!rec) return null;
    const before = rec.status;
    applyPayoutResult(rec, update);
    if (r) await writeJson(FILES.requests, requests);
    else await writeJson(FILES.settlements, settlements);
    if (before !== rec.status) {
      const amt = r ? rec.paidAmount : rec.amount;
      if (rec.status === 'paid') notifyUser(rec.userId, 'Salary paid', `₹${amt} sent${rec.utr ? ` · UTR ${rec.utr}` : ''}`);
      if (rec.status === 'failed') notifyUser(rec.userId, 'Salary payment failed', rec.failureReason || 'Payment failed');
    }
    return rec;
  });
};

router.post('/api/salary/admin/payouts/refresh', verifyToken, requireAdmin, async (req, res) => {
  try {
    const payoutId = String((req.body || {}).payoutId || '');
    if (!payoutId || !payouts.isAutomatic()) return res.status(400).json({ success: false, message: 'Nothing to refresh' });
    const update = await payouts.getPayout(payoutId);
    const rec = await applyProviderUpdate(update);
    res.json({ success: true, status: rec ? rec.status : update.status });
  } catch (e) {
    res.status(502).json({ success: false, message: e.message || 'Failed to check payout' });
  }
});

// RazorpayX webhook (public; checked with the webhook secret). Mounted before
// the login middleware via PUBLIC_API_PATHS.
router.post('/api/salary/payout-webhook', async (req, res) => {
  try {
    if (!payouts.verifyWebhook(req.rawBody, req.headers['x-razorpay-signature'])) {
      return res.status(400).json({ success: false });
    }
    const update = payouts.parseWebhook(req.body);
    if (update) await applyProviderUpdate(update);
    res.json({ success: true });
  } catch (e) {
    console.error('payout webhook failed:', e);
    res.status(500).json({ success: false });
  }
});

// Auto-check: every 2 minutes ask RazorpayX about payouts still "processing",
// so they turn Paid / Failed even when no webhook is configured.
const POLL_MS = 2 * 60 * 1000;
let polling = false;
const pollProcessingPayouts = async () => {
  if (polling || !payouts.isAutomatic()) return;
  polling = true;
  try {
    const [requests, settlements] = await Promise.all([readJson(FILES.requests, []), readJson(FILES.settlements, [])]);
    const ids = [...requests, ...settlements]
      .filter(x => x.status === 'processing' && x.payoutId)
      .map(x => x.payoutId);
    for (const id of ids) {
      try {
        await applyProviderUpdate(await payouts.getPayout(id));
      } catch (e) {
        console.error(`payout auto-check ${id} failed:`, e.message);
      }
    }
  } catch (e) {
    console.error('payout auto-check failed:', e.message);
  } finally {
    polling = false;
  }
};
if (process.env.NODE_ENV !== 'test') setInterval(pollProcessingPayouts, POLL_MS).unref();

module.exports = router;
// exported for tests
module.exports._internal = { monthDetail, summarize, allocate, computeMonth, loadAll };
