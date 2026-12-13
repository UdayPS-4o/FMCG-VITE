// Business KPI dashboard - web port of the VFP DASHBOARD.PRG
// Mounted at /api/dashboard/kpis
//
// Each KPI is its own endpoint so the frontend only loads the cards that are enabled.
// The DBF JSON exports are large (BILLDTL ~200MB), so every source file is parsed once,
// projected to the few fields we need, and cached until its mtime changes.

const express = require('express');
const router = express.Router();
const fs = require('fs');
const path = require('path');
require('dotenv').config();

const IST_OFFSET_MS = 330 * 60 * 1000;
const DAY_MS = 24 * 60 * 60 * 1000;

// ---------- Date helpers (all dates handled as IST 'YYYY-MM-DD' strings) ----------
const toIstDate = (value) => {
  if (!value) return null;
  const t = Date.parse(value);
  if (Number.isNaN(t)) return null;
  return new Date(t + IST_OFFSET_MS).toISOString().slice(0, 10);
};
const todayIst = () => new Date(Date.now() + IST_OFFSET_MS).toISOString().slice(0, 10);
const addDays = (ymd, n) => new Date(Date.parse(`${ymd}T00:00:00Z`) + n * DAY_MS).toISOString().slice(0, 10);
const fyStartYear = (ymd) => {
  const y = Number(ymd.slice(0, 4));
  const m = Number(ymd.slice(5, 7));
  return m < 4 ? y - 1 : y;
};
const fyLabel = (startYear) => `${String(startYear).slice(2)}-${String(startYear + 1).slice(2)}`;

// The third range tab covers the last N days (default 15, adjustable from the UI)
const DEFAULT_RANGE_DAYS = 15;
const MAX_RANGE_DAYS = 366;
const parseDays = (v) => {
  const n = parseInt(v, 10);
  return Number.isFinite(n) && n >= 1 ? Math.min(n, MAX_RANGE_DAYS) : DEFAULT_RANGE_DAYS;
};

const getRefDates = (days = DEFAULT_RANGE_DAYS) => {
  const today = todayIst();
  const curMonStart = `${today.slice(0, 7)}-01`;
  const lastMonEnd = addDays(curMonStart, -1);
  const lastMonStart = `${lastMonEnd.slice(0, 7)}-01`;
  const fy = fyStartYear(today);
  return {
    today,
    yest: addDays(today, -1),
    days,
    rangeStart: addDays(today, -days),
    curMonStart,
    lastMonStart,
    lastMonEnd,
    fyStart: `${fy}-04-01`,
    fyEnd: `${fy + 1}-03-31`,
    fy,
  };
};

// ---------- Cached DBF loading ----------
const { readDbf, dbfPath } = require('../utils/dbfTable');

// Only these fields are decoded for each loader (the projections below use nothing else).
const DETAIL_FIELDS = ['DATE', 'SERIES', 'BILL', 'CODE', 'PRODUCT', 'UNIT', 'MULT_F', 'QTY', 'NET10'];
const LOAD_FIELDS = {
  bill: ['DATE', 'SERIES', 'BILL', 'C_NAME', 'N_B_AMT', 'CASH', 'DUE_DAYS', 'RECD'],
  cash: ['DATE', 'VR', 'C_CODE', 'AC_NAME', 'REMARK', 'CR', 'DR', 'M_GROUP1'],
  cmpl: ['C_CODE', 'C_NAME', 'M_GROUP', 'C_PHONE', 'C_MOBILE'],
  billdtl: DETAIL_FIELDS,
  purdtl: DETAIL_FIELDS,
  pur: ['DATE', 'SERIES', 'BILL', 'C_NAME'],
  company: ['C_CODE', 'C_NAME'],
  pmpl: ['CODE', 'PRODUCT', 'STK'],
  'bill-daily': ['DATE', 'N_B_AMT'],
  'billdtl-daily': ['DATE', 'CODE', 'NET10'],
};

// Prior financial-year folders sit next to the current one: D01-2425, D01-2526, D01-2627 ...
const prevYearFolder = (yearsBack) => {
  const current = process.env.DBF_FOLDER_PATH || '';
  const m = path.basename(current).match(/^(.*?)(\d{2})(\d{2})$/);
  if (!m) return null;
  const start = Number(m[2]) - yearsBack;
  const name = `${m[1]}${String(start).padStart(2, '0')}${String(start + 1).padStart(2, '0')}`;
  return path.join(path.dirname(current), name);
};

// Same rule as the /dashboard page: needs "Dashboard" route access (Admins always allowed).
// req.user is set by the login middleware that runs before this router.
router.use((req, res, next) => {
  const access = req.user?.routeAccess || [];
  if (access.includes('Admin') || access.includes('Dashboard')) return next();
  return res.status(403).json({ message: 'Dashboard access required' });
});

const cache = new Map(); // key -> { mtimeMs, promise }

// Load `fileName` from `folder`, run `project(rows)` on it, and cache the result by mtime.
// The promise is cached so concurrent requests share a single parse of the file.
async function loadProjected(key, folder, fileName, project) {
  const filePath = dbfPath(fileName, folder);
  let stat;
  try {
    stat = await fs.promises.stat(filePath);
  } catch {
    return project([]);
  }
  const cacheKey = `${key}:${filePath}`;
  const hit = cache.get(cacheKey);
  if (hit && hit.mtimeMs === stat.mtimeMs) return hit.promise;

  const promise = readDbf(fileName, { folder, fields: LOAD_FIELDS[key] }).then((rows) => project(rows));
  cache.set(cacheKey, { mtimeMs: stat.mtimeMs, promise });
  promise.catch(() => {
    if (cache.get(cacheKey)?.promise === promise) cache.delete(cacheKey);
  });
  return promise;
}

const num = (v) => (typeof v === 'number' && Number.isFinite(v) ? v : Number(v) || 0);
const str = (v) => (v == null ? '' : String(v).trim());

const getBills = (folder) =>
  loadProjected('bill', folder, 'BILL.json', (rows) =>
    rows.map((r) => ({
      date: toIstDate(r.DATE),
      series: str(r.SERIES),
      bill: r.BILL,
      party: str(r.C_NAME),
      amount: num(r.N_B_AMT),
      cash: str(r.CASH) === 'Y',
      dueDays: num(r.DUE_DAYS),
      recd: str(r.RECD),
    }))
  );

const getCashRaw = () =>
  loadProjected('cash', undefined, 'CASH.json', (rows) =>
    rows.map((r) => ({
      date: toIstDate(r.DATE),
      vr: str(r.VR).toUpperCase(),
      code: str(r.C_CODE),
      party: str(r.AC_NAME),
      remark: str(r.REMARK),
      cr: num(r.CR),
      dr: num(r.DR),
      group: str(r.M_GROUP1),
    }))
  );

// Party master: C_CODE -> { name, group }
const getParties = () =>
  loadProjected('cmpl', undefined, 'CMPL.json', (rows) => {
    const map = new Map();
    rows.forEach((r) => {
      if (r.C_CODE) {
        map.set(str(r.C_CODE), {
          name: str(r.C_NAME),
          group: str(r.M_GROUP),
          // Same lookup order as the cash-receipt / invoice message sending
          mobile: str(r.C_PHONE) || str(r.C_MOBILE),
        });
      }
    });
    return map;
  });

// CASH rows with party name / group filled in from the party master.
// Since Sep 2026 the sale-bill postings (SB-*) in CASH.json carry only C_CODE, with blank
// AC_NAME and M_GROUP1, so relying on those fields drops most sales from DT-group totals.
let cashEnriched = { raw: null, parties: null, value: null };
async function getCash() {
  const [raw, parties] = await Promise.all([getCashRaw(), getParties()]);
  if (cashEnriched.raw === raw && cashEnriched.parties === parties) return cashEnriched.value;
  const value = raw.map((c) => {
    if (c.party && c.group) return c;
    const p = parties.get(c.code);
    return p ? { ...c, party: c.party || p.name, group: c.group || p.group } : c;
  });
  cashEnriched = { raw, parties, value };
  return value;
}

const projectDetail = (rows) =>
  rows.map((r) => ({
    date: toIstDate(r.DATE),
    series: str(r.SERIES),
    bill: r.BILL,
    code: str(r.CODE),
    product: str(r.PRODUCT),
    unit: str(r.UNIT).toUpperCase(),
    multF: num(r.MULT_F),
    qty: num(r.QTY),
    net: num(r.NET10),
  }));

const getBillDtl = (folder) => loadProjected('billdtl', folder, 'BILLDTL.json', projectDetail);
const getPurDtl = () => loadProjected('purdtl', undefined, 'PURDTL.json', projectDetail);

const getPurchases = () =>
  loadProjected('pur', undefined, 'PUR.json', (rows) =>
    rows.map((r) => ({ date: toIstDate(r.DATE), series: str(r.SERIES), bill: r.BILL, party: str(r.C_NAME) }))
  );

const getCompanies = () =>
  loadProjected('company', undefined, 'COMPANY.json', (rows) => {
    const map = {};
    rows.forEach((r) => {
      if (r.C_CODE) map[str(r.C_CODE).toUpperCase()] = str(r.C_NAME);
    });
    return map;
  });

const getProducts = () =>
  loadProjected('pmpl', undefined, 'PMPL.json', (rows) =>
    rows.map((r) => ({ code: str(r.CODE), product: str(r.PRODUCT), stock: num(r.STK) }))
  );

// Monthly sales totals per FY for a year folder ({ 'YYYY-MM': amount })
// Daily amounts are kept per month (31 slots) so "sales till day N" can be worked out for any
// month on any day without re-reading the files.
const newDays = () => Array(31).fill(0);
// Sum of days 1..day (a month shorter than `day` simply gives its full total)
const tillDay = (days, day) => (days ? days.slice(0, day).reduce((s, v) => s + v, 0) : 0);

// Sales per month for a year folder: { 'YYYY-MM': { total, days: [31 daily amounts] } }
const getMonthlyBillTotals = (folder) =>
  loadProjected('bill-daily', folder, 'BILL.json', (rows) => {
    const out = {};
    rows.forEach((r) => {
      const d = toIstDate(r.DATE);
      if (!d) return;
      const k = d.slice(0, 7);
      const amt = num(r.N_B_AMT);
      out[k] = out[k] || { total: 0, days: newDays() };
      out[k].total += amt;
      out[k].days[Number(d.slice(8, 10)) - 1] += amt;
    });
    return out;
  });

// Company-wise sales per month for a year folder: { 'YYYY-MM': { CC: { total, days } } }
const getMonthlyCompanyTotals = (folder) =>
  loadProjected('billdtl-daily', folder, 'BILLDTL.json', (rows) => {
    const out = {};
    rows.forEach((r) => {
      const net = num(r.NET10);
      if (net <= 0) return;
      const d = toIstDate(r.DATE);
      if (!d) return;
      const k = d.slice(0, 7);
      const cc = str(r.CODE).slice(0, 2).toUpperCase();
      out[k] = out[k] || {};
      out[k][cc] = out[k][cc] || { total: 0, days: newDays() };
      out[k][cc].total += net;
      out[k][cc].days[Number(d.slice(8, 10)) - 1] += net;
    });
    return out;
  });

// ---------- Shared helpers ----------
const RANGES = ['today', 'yest', 'lastN'];
const inRange = (d, range, ref) => {
  if (!d) return false;
  if (range === 'today') return d === ref.today;
  if (range === 'yest') return d === ref.yest;
  return d >= ref.rangeStart && d <= ref.today;
};
const sum = (rows, key = 'amount') => rows.reduce((s, r) => s + num(r[key]), 0);
const round2 = (n) => Math.round(n * 100) / 100;
const companyLabel = (cc, companies) => `(${cc}) ${companies[cc] || ''}`.trim();

const byRange = (rows, ref, dateKey = 'date') => {
  const out = {};
  RANGES.forEach((range) => {
    const list = rows.filter((r) => inRange(r[dateKey], range, ref));
    out[range] = { rows: list, total: round2(sum(list)), count: list.length };
  });
  return out;
};

const companyBreakdown = (details, companies, ref) => {
  const out = {};
  RANGES.forEach((range) => {
    const totals = {};
    details.forEach((d) => {
      if (d.net <= 0 || !inRange(d.date, range, ref)) return;
      const cc = d.code.slice(0, 2).toUpperCase();
      totals[cc] = (totals[cc] || 0) + d.net;
    });
    const rows = Object.entries(totals)
      .map(([code, amount]) => ({ code, company: companyLabel(code, companies), amount: round2(amount) }))
      .sort((a, b) => b.amount - a.amount);
    out[range] = { rows, total: round2(sum(rows)), count: rows.length };
  });
  return out;
};

const MONTHS = ['Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec', 'Jan', 'Feb', 'Mar'];
// 'YYYY-MM' -> { fy, idx } where idx is 0 for April .. 11 for March
const fyMonthIndex = (ym) => {
  const y = Number(ym.slice(0, 4));
  const m = Number(ym.slice(5, 7));
  return { fy: m < 4 ? y - 1 : y, idx: m >= 4 ? m - 4 : m + 8 };
};

// ---------- KPI handlers ----------
const handlers = {
  // 1. SALES: bills for today / yesterday / last 15 days (cash vs credit)
  async sales(days) {
    const ref = getRefDates(days);
    const bills = await getBills();
    const rows = bills
      .filter((b) => b.date && b.date >= ref.rangeStart && b.date <= ref.today)
      .map((b) => ({ date: b.date, billNo: `${b.series}-${b.bill}`, party: b.party, amount: round2(b.amount), cash: b.cash }))
      .sort((a, b) => (a.date === b.date ? b.amount - a.amount : b.date.localeCompare(a.date)));
    return byRange(rows, ref);
  },

  // 2. CASH RECEIPTS (vouchers CR-*)
  async cash(days) {
    return receipts('CR', days);
  },

  // 3. CHEQUE / BANK RECEIPTS (vouchers BR-*)
  async cheque(days) {
    return receipts('BR', days);
  },

  // 4. DUE: unpaid bills whose (bill date + due days) falls in the range
  async due(days) {
    const ref = getRefDates(days);
    const bills = await getBills();
    const rows = bills
      // Unpaid = RECD not 'Y'. Since Sep 2026 new bills are saved with RECD blank instead of 'N',
      // so checking for 'N' dropped every recent bill. Cash bills are settled at the counter
      // (and mostly have 0 due days), so only credit bills can fall due.
      .filter((b) => b.recd !== 'Y' && !b.cash && b.date)
      .map((b) => ({
        date: addDays(b.date, b.dueDays),
        billDate: b.date,
        billNo: `${b.series}-${b.bill}`,
        party: b.party,
        amount: round2(b.amount),
      }))
      .filter((r) => r.date >= ref.rangeStart && r.date <= ref.today)
      .sort((a, b) => (a.date === b.date ? b.amount - a.amount : b.date.localeCompare(a.date)));
    return byRange(rows, ref);
  },

  // 5. COMPANY-WISE SALES
  async 'company-sales'(days) {
    const [details, companies] = await Promise.all([getBillDtl(), getCompanies()]);
    return companyBreakdown(details, companies, getRefDates(days));
  },

  // 6. COMPANY-WISE PURCHASE
  async 'company-purchase'(days) {
    const [details, companies] = await Promise.all([getPurDtl(), getCompanies()]);
    return companyBreakdown(details, companies, getRefDates(days));
  },

  // 7. SALES TREND: monthly (current FY) and yearly comparison (last 3 FYs)
  async trend() {
    const ref = getRefDates();
    const companies = await getCompanies();
    const folders = [prevYearFolder(2), prevYearFolder(1), process.env.DBF_FOLDER_PATH].filter(Boolean);
    const fyYears = [ref.fy - 2, ref.fy - 1, ref.fy];

    // "Till day N" comparison: each month's sales from the 1st up to today's day-of-month
    const mtdDay = Number(ref.today.slice(8, 10));

    const yearly = {}; // fy -> [12]
    const yearlyMtd = {}; // fy -> [12] sales till mtdDay
    const yearlyCo = {}; // fy -> [12] of { CC: amt }
    const yearlyCoMtd = {}; // fy -> [12] of { CC: amt till mtdDay }
    fyYears.forEach((fy) => {
      yearly[fy] = Array(12).fill(0);
      yearlyMtd[fy] = Array(12).fill(0);
      yearlyCo[fy] = Array.from({ length: 12 }, () => ({}));
      yearlyCoMtd[fy] = Array.from({ length: 12 }, () => ({}));
    });

    for (const folder of folders) {
      const [monthTotals, coTotals] = await Promise.all([
        getMonthlyBillTotals(folder),
        getMonthlyCompanyTotals(folder),
      ]);
      Object.entries(monthTotals).forEach(([ym, m]) => {
        const { fy, idx } = fyMonthIndex(ym);
        if (!yearly[fy]) return;
        yearly[fy][idx] += m.total;
        yearlyMtd[fy][idx] += tillDay(m.days, mtdDay);
      });
      Object.entries(coTotals).forEach(([ym, byCo]) => {
        const { fy, idx } = fyMonthIndex(ym);
        if (!yearlyCo[fy]) return;
        Object.entries(byCo).forEach(([cc, m]) => {
          yearlyCo[fy][idx][cc] = (yearlyCo[fy][idx][cc] || 0) + m.total;
          yearlyCoMtd[fy][idx][cc] = (yearlyCoMtd[fy][idx][cc] || 0) + tillDay(m.days, mtdDay);
        });
      });
    }

    const topCompanies = (obj, limit) =>
      Object.entries(obj)
        .sort((a, b) => b[1] - a[1])
        .slice(0, limit)
        .map(([cc, amount]) => ({ company: companyLabel(cc, companies), amount: Math.round(amount) }));

    const curValues = yearly[ref.fy].map(round2);
    const curTotalCo = {};
    yearlyCo[ref.fy].forEach((m) =>
      Object.entries(m).forEach(([cc, amt]) => {
        curTotalCo[cc] = (curTotalCo[cc] || 0) + amt;
      })
    );

    // Full per-company monthly figures for the company comparison picker:
    // companySeries[code][fyLabel] = [12 monthly amounts, Apr..Mar]
    // companySeriesMtd has the same shape, with each month's sales till mtdDay
    const companySeries = {};
    const companySeriesMtd = {};
    const companyTotals = {};
    const emptyFySeries = () => Object.fromEntries(fyYears.map((y) => [fyLabel(y), Array(12).fill(0)]));
    fyYears.forEach((fy) => {
      yearlyCo[fy].forEach((byCo, idx) => {
        Object.entries(byCo).forEach(([cc, amt]) => {
          companySeries[cc] = companySeries[cc] || emptyFySeries();
          companySeriesMtd[cc] = companySeriesMtd[cc] || emptyFySeries();
          companySeries[cc][fyLabel(fy)][idx] = round2(companySeries[cc][fyLabel(fy)][idx] + amt);
          companySeriesMtd[cc][fyLabel(fy)][idx] = round2(yearlyCoMtd[fy][idx][cc] || 0);
          companyTotals[cc] = (companyTotals[cc] || 0) + (fy === ref.fy ? amt : 0);
        });
      });
    });
    // Sorted by current-FY sales so the biggest companies come first in the picker
    const companyList = Object.keys(companySeries)
      .map((code) => ({ code, company: companyLabel(code, companies), curFyTotal: round2(companyTotals[code] || 0) }))
      .sort((a, b) => b.curFyTotal - a.curFyTotal || a.company.localeCompare(b.company));

    return {
      months: MONTHS,
      // Day of month the *Mtd figures run up to, and today's position (FY index 0 = Apr)
      mtdDay,
      currentMonthIndex: fyMonthIndex(ref.today.slice(0, 7)).idx,
      companyList,
      companySeries,
      companySeriesMtd,
      monthly: {
        fy: fyLabel(ref.fy),
        values: curValues,
        mtdValues: yearlyMtd[ref.fy].map(round2),
        total: round2(sum(curValues.map((amount) => ({ amount })))),
        companies: yearlyCo[ref.fy].map((m) => topCompanies(m, 12)),
        totalCompanies: topCompanies(curTotalCo, 12),
      },
      yearly: fyYears.map((fy) => ({
        fy: fyLabel(fy),
        values: yearly[fy].map(round2),
        mtdValues: yearlyMtd[fy].map(round2),
        total: round2(yearly[fy].reduce((s, v) => s + v, 0)),
        companies: yearlyCo[fy].map((m) => topCompanies(m, 10)),
      })),
    };
  },

  // 8. SALES RECOVERY %: DT-group parties, sales (DR) vs recovery (CR)
  async 'sales-recovery'() {
    const ref = getRefDates();
    const cash = await getCash();
    const parties = new Map();
    cash.forEach((c) => {
      if (c.group !== 'DT' || !c.date || c.date < ref.fyStart || c.date > ref.today) return;
      const key = c.party || '(blank)';
      if (!parties.has(key)) {
        parties.set(key, { party: key, lastSales: 0, lastRec: 0, curSales: 0, curRec: 0, fySales: 0, fyRec: 0 });
      }
      const p = parties.get(key);
      if (c.date >= ref.lastMonStart && c.date <= ref.lastMonEnd) {
        p.lastSales += c.dr;
        p.lastRec += c.cr;
      }
      if (c.date >= ref.curMonStart) {
        p.curSales += c.dr;
        p.curRec += c.cr;
      }
      p.fySales += c.dr;
      p.fyRec += c.cr;
    });

    const rows = [...parties.values()]
      .filter((p) => p.lastSales || p.lastRec || p.curSales || p.curRec || p.fySales || p.fyRec)
      .map((p) => Object.fromEntries(Object.entries(p).map(([k, v]) => [k, typeof v === 'number' ? round2(v) : v])))
      .sort((a, b) => a.party.localeCompare(b.party));

    const totals = rows.reduce(
      (t, r) => {
        ['lastSales', 'lastRec', 'curSales', 'curRec', 'fySales', 'fyRec'].forEach((k) => (t[k] += r[k]));
        return t;
      },
      { lastSales: 0, lastRec: 0, curSales: 0, curRec: 0, fySales: 0, fyRec: 0 }
    );

    return {
      periods: {
        last: { from: ref.lastMonStart, to: ref.lastMonEnd },
        cur: { from: ref.curMonStart, to: ref.today },
        fy: { from: ref.fyStart, to: ref.today },
      },
      rows,
      totals: Object.fromEntries(Object.entries(totals).map(([k, v]) => [k, round2(v)])),
    };
  },

  // 9. STOCK ANALYSIS: fast / slow / non-moving based on last 90 days of sales (in PCS)
  async stock() {
    const LOOKBACK_DAYS = 90;
    const today = todayIst();
    const from = addDays(today, -LOOKBACK_DAYS);
    const [details, products, companies] = await Promise.all([getBillDtl(), getProducts(), getCompanies()]);
    // Company = first two letters of the item code (same rule as the company-wise sales pie)
    const coOf = (code) => code.slice(0, 2).toUpperCase();

    const moved = new Map();
    details.forEach((d) => {
      if (!d.date || d.date < from) return;
      const pcs = d.unit === 'PCS' ? d.qty : d.qty * Math.max(d.multF, 1);
      moved.set(d.code, (moved.get(d.code) || 0) + pcs);
    });

    const productMap = new Map(products.map((p) => [p.code, p]));
    const fast = [];
    const slow = [];
    moved.forEach((totalQty, code) => {
      const p = productMap.get(code);
      if (!p) return;
      const avgQty = Math.round((totalQty / LOOKBACK_DAYS) * 100) / 100;
      const row = {
        code,
        co: coOf(code),
        product: p.product,
        avgQty,
        stock: p.stock,
        daysLeft: avgQty > 0 && p.stock > 0 ? Math.round(p.stock / avgQty) : null,
      };
      if (avgQty >= 2) fast.push(row);
      else if (avgQty > 0) slow.push(row);
    });
    fast.sort((a, b) => b.avgQty - a.avgQty);
    slow.sort((a, b) => b.avgQty - a.avgQty);

    const nonMoving = products
      .filter((p) => p.stock > 0 && !moved.has(p.code))
      .map((p) => ({ code: p.code, co: coOf(p.code), product: p.product, avgQty: 0, stock: p.stock, daysLeft: null }))
      .sort((a, b) => a.product.localeCompare(b.product));

    // Companies that appear in any of the three lists, for the company filter
    const coCounts = {};
    [...fast, ...slow, ...nonMoving].forEach((r) => {
      coCounts[r.co] = (coCounts[r.co] || 0) + 1;
    });
    const companyList = Object.entries(coCounts)
      .map(([code, items]) => ({ code, company: companyLabel(code, companies), items }))
      .sort((a, b) => b.items - a.items || a.company.localeCompare(b.company));

    return { lookbackDays: LOOKBACK_DAYS, companies: companyList, fast, slow, nonMoving };
  },
};

async function receipts(prefix, days) {
  const ref = getRefDates(days);
  const cash = await getCash();
  const rows = cash
    .filter((c) => c.cr > 0 && c.vr.startsWith(prefix) && c.date && c.date >= ref.rangeStart && c.date <= ref.today)
    .map((c) => ({ date: c.date, voucher: c.vr, party: c.party, remark: c.remark, amount: round2(c.cr) }))
    .sort((a, b) => (a.date === b.date ? b.amount - a.amount : b.date.localeCompare(a.date)));
  return byRange(rows, ref);
}

// Company drill-down (pie legend click): item-wise detail and summary
// GET /api/dashboard/kpis/company-detail?type=sales|purchase&code=MK&range=today|yest|lastN&days=15
router.get('/company-detail', async (req, res) => {
  try {
    const type = req.query.type === 'purchase' ? 'purchase' : 'sales';
    const code = str(req.query.code).toUpperCase().slice(0, 2);
    const range = RANGES.includes(req.query.range) ? req.query.range : 'today';
    if (!code) return res.status(400).json({ message: 'code is required' });

    const ref = getRefDates(parseDays(req.query.days));
    const [details, headers] =
      type === 'sales' ? await Promise.all([getBillDtl(), getBills()]) : await Promise.all([getPurDtl(), getPurchases()]);

    const partyByBill = new Map(headers.map((h) => [`${h.series}|${h.bill}|${h.date}`, h.party]));
    const unitLabel = (d) => (d.multF === 1 ? 'PCS' : 'BOX');

    const lines = details
      .filter((d) => d.net > 0 && d.code.slice(0, 2).toUpperCase() === code && inRange(d.date, range, ref))
      .map((d) => ({
        code: d.code,
        product: d.product,
        party: partyByBill.get(`${d.series}|${d.bill}|${d.date}`) || '',
        unit: unitLabel(d),
        qty: d.qty,
        amount: round2(d.net),
      }))
      .sort((a, b) => b.amount - a.amount);

    const summaryMap = new Map();
    lines.forEach((l) => {
      const key = `${l.code}|${l.unit}`;
      if (!summaryMap.has(key)) summaryMap.set(key, { code: l.code, product: l.product, unit: l.unit, qty: 0, amount: 0 });
      const s = summaryMap.get(key);
      s.qty += l.qty;
      s.amount = round2(s.amount + l.amount);
    });
    const summary = [...summaryMap.values()].sort((a, b) => b.amount - a.amount);

    res.json({ type, code, range, detail: lines, summary, total: round2(sum(lines)) });
  } catch (error) {
    console.error('Error building company detail:', error);
    res.status(500).json({ message: 'Error building company detail' });
  }
});

router.get('/:kpi', async (req, res) => {
  const handler = handlers[req.params.kpi];
  if (!handler) return res.status(404).json({ message: `Unknown KPI: ${req.params.kpi}` });
  try {
    const days = parseDays(req.query.days);
    const data = await handler(days);
    res.json({ kpi: req.params.kpi, generatedAt: new Date().toISOString(), ref: getRefDates(days), data });
  } catch (error) {
    console.error(`Error building KPI ${req.params.kpi}:`, error);
    res.status(500).json({ message: `Error building KPI ${req.params.kpi}` });
  }
});

// ---------- Balance reminder (Balance Uddhari card) ----------
// POST /api/dashboard/kpis/balance-reminder  { channel: 'wa' | 'sms', partyCode, partyName, balance }
// Sends one party's reminder; the UI calls it once per party (also for "Send all") so each
// button can turn green/red as its result comes back. Uses the same senders as the
// cash-receipt and invoice merges: WhatsApp via whatsapp.js /send, SMS via the Arihant gateway.
const axios = require('axios');

// DD.MM.YYYY in IST, as used in the approved templates
const reminderDate = () => {
  const d = todayIst();
  return `${d.slice(8, 10)}.${d.slice(5, 7)}.${d.slice(0, 4)}`;
};

async function sendBalanceWhatsApp(mobile, partyName, date, amount) {
  const raw = mobile.replace(/\D/g, '');
  // Only treat as already prefixed when it is exactly 91 + 10 digits (same guard as cash receipts)
  const to = raw.startsWith('91') && raw.length === 12 ? `+${raw}` : `+91${raw}`;
  const res = await axios.post(
    `http://127.0.0.1:${process.env.WHATSAPP_PORT || 4292}/send`,
    {
      to,
      type: 'template',
      // Approved CXBot template "balrem":
      // Dear *{{1}}* Your balance as on *{{2}}* is *Rs. {{3}}* kindly clear balance Regards EKTA ENTERPRISES
      templateName: 'balrem',
      language: { code: 'en' },
      components: { body: { params: [partyName.substring(0, 30), date, amount] } },
    },
    { headers: { 'Content-Type': 'application/json' }, timeout: 30000, validateStatus: () => true }
  );
  const ok = res.status >= 200 && res.status < 300 && !res.data?.error;
  return {
    ok,
    detail: ok
      ? res.data?.data?.[0]?.messageId || res.data?.id || 'sent'
      : res.data?.message || res.data?.error?.message || `WhatsApp service returned HTTP ${res.status}`,
  };
}

async function sendBalanceSms(mobile, date, amount) {
  // Must match the DLT-registered template exactly
  const text = `Your balance as on ${date} is Rs. ${amount} kindly clear balance Regards EKTA ENTERPRISES`;
  const res = await axios.get('https://control.arihantglobal.in/fe/api/v1/send', {
    params: {
      username: 'ektaenterprises.trans',
      password: 'sbe3d',
      dltPrincipalEntityId: '1501397800000015092',
      from: 'EKTAEN',
      to: '91' + mobile.replace(/\D/g, '').slice(-10),
      text,
      unicode: false,
    },
    timeout: 30000,
    validateStatus: () => true,
  });
  const ok = res.data && res.data.statusCode == 200;
  return { ok, detail: ok ? 'sent' : res.data?.message || res.data?.statusText || `SMS gateway returned HTTP ${res.status}` };
}

router.post('/balance-reminder', async (req, res) => {
  const { channel, partyCode, partyName, balance } = req.body || {};
  const code = str(partyCode);
  const amountNum = Number(balance);
  const log = (ok, detail) =>
    console.log(`[Balance Reminder] ${channel} ${code} by ${req.user?.name || req.user?.id || '?'}: ${ok ? 'OK' : 'FAILED'} ${detail}`);

  if (channel !== 'wa' && channel !== 'sms') return res.status(400).json({ ok: false, error: 'channel must be wa or sms' });
  if (!code) return res.status(400).json({ ok: false, error: 'partyCode is required' });
  if (!(amountNum > 0)) return res.status(400).json({ ok: false, error: 'Balance must be greater than zero' });

  try {
    const party = (await getParties()).get(code);
    const mobile = party?.mobile || '';
    const digits = mobile.replace(/\D/g, '');
    if (digits.length < 10) {
      log(false, 'no valid mobile');
      return res.json({ ok: false, error: mobile ? `Invalid mobile number: ${mobile}` : 'No mobile number in party master' });
    }

    const name = str(partyName) || party.name || code;
    const date = reminderDate();
    const amount = amountNum.toFixed(2);
    const result =
      channel === 'wa' ? await sendBalanceWhatsApp(mobile, name, date, amount) : await sendBalanceSms(mobile, date, amount);

    log(result.ok, result.detail);
    res.json({ ok: result.ok, error: result.ok ? undefined : String(result.detail), mobile: `******${digits.slice(-4)}` });
  } catch (error) {
    log(false, error.message);
    res.json({ ok: false, error: error.code === 'ECONNREFUSED' && channel === 'wa' ? 'WhatsApp service is not running' : error.message });
  }
});

module.exports = router;
