'use strict';
/**
 * Notification Suite → "WA Promotions" (admin, JWT via global middleware).
 * Mounted at /api/wa-promotions.
 *
 *   GET  /templates                 carousel templates (config.json "companies")
 *   POST /templates                 add a template   { key, label, template, cards, brands }
 *   PUT  /templates/:key            save cards / details { skus, label, template, cards, brands, greeting }
 *   GET  /templates/:key/suggest    auto-picked cards for that template
 *   GET  /products                  all app products, flagged sendable or not
 *   POST /hindi                     { texts } → { hindi: { english: hindi } } for the card text
 *   GET  /audience                  subgroups + retailers with a mobile number (CMPL debtors)
 *   GET  /skipped                   retailers left out because WhatsApp could not deliver to them
 *   POST /skipped/allow             { phones } send to them again
 *   POST /send                      start a send job { key, skus, audience:{mode,subgroups,users}, testPhone, force }
 *   GET  /jobs                      recent jobs     GET /jobs/:id   one job (+ delivery statuses)
 *   POST /jobs/:id/stop             stop a running job after the current message
 */
const express = require('express');
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const wa = require('../services/waCarousel');
const { readDbf } = require('../utils/dbfTable');

const router = express.Router();
const JOBS_FILE = path.join(wa.DATA_DIR, 'jobs.json');
const JOB_DIR = path.join(wa.DATA_DIR, 'jobs');
fs.mkdirSync(JOB_DIR, { recursive: true });
// Own / staff numbers left out of "All" and "Subgroup" sends (config.json "excludePhones" overrides).
const DEFAULT_EXCLUDE = ['9179174888', '9826623188', '8080121020'];

const last10 = (v) => String(v || '').replace(/\D/g, '').slice(-10);
const validMobile = (d) => /^[6-9]\d{9}$/.test(d);

// ── audience (CMPL debtors with a mobile) ────────────────────────────────────
let audienceCache = { at: 0, data: null };
async function getAudience() {
  if (audienceCache.data && Date.now() - audienceCache.at < 10 * 60 * 1000) return audienceCache.data;
  const rows = await readDbf('CMPL');
  const groupName = {};
  for (const p of rows) {
    if (/^[A-Z]{2}000$/i.test(p.C_CODE || '')) groupName[p.C_CODE.slice(0, 2).toUpperCase()] = p.C_NAME;
  }
  const users = [];
  const seen = new Set();
  for (const p of rows) {
    const code = String(p.C_CODE || '').toUpperCase();
    if (p.M_GROUP !== 'DT' || !code || /000$/.test(code) || p._deleted) continue;
    let phone = '';
    for (const f of [p.WA_MOB, p.C_MOBILE, p.C_PHONE]) {
      for (const n of String(f || '').split(/[,/]/)) {
        const d = last10(n);
        if (validMobile(d)) { phone = d; break; }
      }
      if (phone) break;
    }
    if (!phone || seen.has(code)) continue;
    seen.add(code);
    users.push({ code, name: String(p.C_NAME || '').trim(), phone, place: String(p.C_PLACE || '').trim(), subgroup: code.slice(0, 2) });
  }
  users.sort((a, b) => a.name.localeCompare(b.name));
  const counts = {};
  for (const u of users) counts[u.subgroup] = (counts[u.subgroup] || 0) + 1;
  const subgroups = Object.keys(counts).sort().map((c) => ({ code: c, name: groupName[c] || c, count: counts[c] }));
  audienceCache = { at: Date.now(), data: { subgroups, users } };
  return audienceCache.data;
}

/** Everyone the audience matches, split into who gets the send and who is skipped (earlier delivery failure). */
async function splitRecipients(audience, cfg) {
  const all = await resolveRecipients(audience, cfg);
  const { skip } = syncSkips();
  return { list: all.filter((r) => !skip[r.phone]), skipped: all.filter((r) => skip[r.phone]) };
}

async function resolveRecipients(audience = {}, cfg) {
  const { users } = await getAudience();
  const exclude = new Set((cfg.excludePhones || DEFAULT_EXCLUDE).map(last10));
  let list = [];
  if (audience.mode === 'all') list = users.filter((u) => !exclude.has(u.phone));
  else if (audience.mode === 'subgroup') {
    const sg = new Set((audience.subgroups || []).map((s) => String(s).toUpperCase()));
    list = users.filter((u) => sg.has(u.subgroup) && !exclude.has(u.phone));
  } else if (audience.mode === 'user') {
    const pick = new Set((audience.users || []).map((s) => String(s).toUpperCase()));
    list = users.filter((u) => pick.has(u.code));
  }
  const byPhone = new Map();
  for (const u of list) if (!byPhone.has(u.phone)) byPhone.set(u.phone, { phone: u.phone, name: u.name, code: u.code });
  return [...byPhone.values()];
}

// ── jobs ─────────────────────────────────────────────────────────────────────
const jobs = new Map();
let running = null;
function loadJobHistory() {
  try { return JSON.parse(fs.readFileSync(JOBS_FILE, 'utf8')); } catch { return []; }
}
function saveJob(job) {
  const hist = loadJobHistory().filter((j) => j.id !== job.id);
  hist.unshift(publicJob(job, false));
  fs.writeFileSync(JOBS_FILE, JSON.stringify(hist.slice(0, 100), null, 1));
  fs.writeFileSync(path.join(JOB_DIR, `${job.id}.json`), JSON.stringify(publicJob(job)));
}
function publicJob(j, withResults = true) {
  const { stop, ...rest } = j;
  return withResults ? rest : { ...rest, results: undefined };
}

// Delivery statuses from the AOC webhook logs (message_status events).
function deliveryStatuses(messageIds, sinceIso) {
  const want = new Set(messageIds.filter(Boolean));
  const out = {};
  if (!want.size) return out;
  const rank = { sent: 1, delivered: 2, read: 3, failed: 4 };
  const days = new Set([sinceIso.slice(0, 10), new Date().toISOString().slice(0, 10)]);
  for (const day of days) {
    let text = '';
    try { text = fs.readFileSync(path.join(wa.INBOX_LOG_DIR, `${day}.jsonl`), 'utf8'); } catch { continue; }
    for (const l of text.split('\n')) {
      if (!l.includes('message_status')) continue;
      let e; try { e = JSON.parse(l); } catch { continue; }
      const p = e.payload || {};
      if (!want.has(p.messageId)) continue;
      const st = p.statuses || {};
      const s = st.status;
      if ((rank[s] || 0) > (rank[(out[p.messageId] || {}).status] || 0)) {
        out[p.messageId] = { status: s, code: st.error ? st.error.code : undefined, error: st.error ? (st.error.title || st.error.message || st.error.code) : undefined };
      }
    }
  }
  return out;
}

// ── learn from failures: skip retailers WhatsApp could not deliver to ─────────
const FAIL_REASONS = {
  131026: 'Number not on WhatsApp, or cannot receive it',
  131049: 'WhatsApp is limiting marketing messages to this retailer',
  130472: 'WhatsApp test group, marketing messages blocked',
};
let skipSyncAt = 0;
/** Read delivery results of the last 3 days' campaigns into skipped.json. Returns the skip data. */
function syncSkips() {
  const data = wa.loadSkips();
  if (Date.now() - skipSyncAt < 20 * 1000) return data;
  const since = new Date(Date.now() - 3 * 86400000).toISOString();
  const byId = new Map(loadJobHistory().map((j) => [j.id, j]));
  for (const j of jobs.values()) byId.set(j.id, j);
  const list = [...byId.values()].filter((j) => !j.test && j.startedAt > since).sort((a, b) => a.startedAt.localeCompare(b.startedAt));
  const before = JSON.stringify(data);
  for (const j of list) {
    let results = j.results;
    if (!results) {
      try { results = JSON.parse(fs.readFileSync(path.join(JOB_DIR, `${j.id}.json`), 'utf8')).results || []; } catch { continue; }
    }
    const st = deliveryStatuses(results.map((r) => r.messageId), j.startedAt);
    for (const r of results) {
      const d = st[r.messageId];
      if (!d) continue;
      const old = data.skip[r.phone];
      if (d.status === 'failed') {
        if ((data.allowed[r.phone] || '') > j.startedAt || (old && old.at >= j.startedAt)) continue;
        data.skip[r.phone] = { name: r.name || '', reason: FAIL_REASONS[d.code] || String(d.error || 'Not delivered'), code: d.code, at: j.startedAt, job: j.id };
      } else if ((d.status === 'delivered' || d.status === 'read') && old && old.at < j.startedAt) {
        delete data.skip[r.phone]; // a later send got through
      }
    }
  }
  if (JSON.stringify(data) !== before) wa.saveSkips(data);
  skipSyncAt = Date.now();
  return data;
}

// ── routes ───────────────────────────────────────────────────────────────────
const templateView = (key, co) => ({
  key, label: co.label || key, template: co.template, cards: co.cards,
  brands: co.brands || [], brandPrefix: co.brandPrefix || '', skus: co.skus || [], greeting: co.greeting || '',
  overrides: co.overrides || {}, hindi: !!co.hindi,
});

router.get('/templates', (req, res) => {
  const cfg = wa.loadConfig();
  res.json({
    templates: Object.entries(cfg.companies).map(([k, co]) => templateView(k, co)),
    excludePhones: cfg.excludePhones || DEFAULT_EXCLUDE,
  });
});

router.post('/templates', (req, res) => {
  const { key, label, template, cards, brands } = req.body || {};
  const k = String(key || template || '').trim().toLowerCase().replace(/[^a-z0-9_]/g, '_');
  const n = parseInt(cards, 10);
  if (!k || !template || !(n >= 2 && n <= 10)) return res.status(400).json({ error: 'key/template name and 2–10 cards are required' });
  const cfg = wa.loadConfig();
  if (cfg.companies[k]) return res.status(409).json({ error: `Template "${k}" already exists` });
  cfg.companies[k] = { label: label || k, template: String(template).trim(), cards: n, brandPrefix: '', brands: Array.isArray(brands) ? brands : [], skus: [] };
  wa.saveConfig(cfg);
  res.json(templateView(k, cfg.companies[k]));
});

router.put('/templates/:key', (req, res) => {
  const cfg = wa.loadConfig();
  const co = cfg.companies[req.params.key];
  if (!co) return res.status(404).json({ error: 'Unknown template' });
  const b = req.body || {};
  if (b.skus !== undefined) co.skus = wa.codeList(b.skus);
  if (b.overrides !== undefined) {
    // keep edited card text only for products on the saved cards
    const keep = new Set(co.skus || []);
    co.overrides = {};
    for (const [code, o] of Object.entries(b.overrides || {})) {
      const c = wa.cleanOverride(o);
      if (keep.has(code.toUpperCase()) && Object.keys(c).length) co.overrides[code.toUpperCase()] = c;
    }
  }
  if (b.hindi !== undefined) co.hindi = !!b.hindi;
  if (b.label !== undefined) co.label = String(b.label);
  if (b.template !== undefined) co.template = String(b.template).trim();
  if (b.cards !== undefined) {
    const n = parseInt(b.cards, 10);
    if (!(n >= 2 && n <= 10)) return res.status(400).json({ error: 'cards must be 2–10' });
    co.cards = n;
  }
  if (b.brands !== undefined) co.brands = Array.isArray(b.brands) ? b.brands : [];
  if (b.greeting !== undefined) co.greeting = String(b.greeting);
  wa.saveConfig(cfg);
  res.json(templateView(req.params.key, co));
});

router.get('/templates/:key/suggest', async (req, res) => {
  try {
    const cfg = wa.loadConfig();
    const co = cfg.companies[req.params.key];
    if (!co) return res.status(404).json({ error: 'Unknown template' });
    const products = await wa.loadProducts();
    const { picked } = wa.pickSkus(products, co, co.cards, [], wa.codeList(co.exclude), cfg);
    res.json({ skus: picked.map((p) => p.CODE) });
  } catch (e) {
    res.status(500).json({ error: e.message });
  }
});

router.get('/products', async (req, res) => {
  try {
    const products = await wa.loadProducts(req.query.refresh === '1');
    res.json(products.map((p) => ({
      code: String(p.CODE).toUpperCase(),
      name: p.PRODUCT,
      brand: p.brand_code || '',
      image: p.image_url || '',
      mrp: wa.num(p.MRP1),
      rate: wa.num(p.RATE1),
      stock: wa.num(p.stock),
      unit1: p.UNIT_1, unit2: p.UNIT_2, mult: wa.num(p.MULT_F),
      offer: wa.offerText(p),
      scheme: !!wa.bestScheme(p),
      sendable: wa.sendable(p),
      reason: wa.whyNot(p),
    })));
  } catch (e) {
    res.status(500).json({ error: e.message });
  }
});

router.post('/hindi', async (req, res) => {
  try {
    const { texts } = req.body || {};
    if (!Array.isArray(texts) || texts.length > 40) return res.status(400).json({ error: 'texts must be a list of up to 40' });
    res.json({ hindi: await wa.toHindi(texts.map((t) => String(t || '').slice(0, 120))) });
  } catch (e) {
    console.error('[waPromotions/hindi]', e.message);
    res.status(502).json({ error: e.message });
  }
});

router.get('/audience', async (req, res) => {
  try {
    res.json(await getAudience());
  } catch (e) {
    res.status(500).json({ error: e.message });
  }
});

router.post('/audience/count', async (req, res) => {
  try {
    const { list, skipped } = await splitRecipients(req.body || {}, wa.loadConfig());
    res.json({ count: list.length, skipped: skipped.length, sample: list.slice(0, 5) });
  } catch (e) {
    res.status(500).json({ error: e.message });
  }
});

router.get('/skipped', (req, res) => {
  try {
    const { skip } = syncSkips();
    res.json(Object.entries(skip).map(([phone, s]) => ({ phone, ...s })).sort((a, b) => a.reason.localeCompare(b.reason) || a.name.localeCompare(b.name)));
  } catch (e) {
    res.status(500).json({ error: e.message });
  }
});

router.post('/skipped/allow', (req, res) => {
  try {
    const phones = (Array.isArray(req.body && req.body.phones) ? req.body.phones : []).map(last10).filter(validMobile);
    if (!phones.length) return res.status(400).json({ error: 'phones are required' });
    const data = syncSkips();
    for (const p of phones) { delete data.skip[p]; data.allowed[p] = new Date().toISOString(); }
    wa.saveSkips(data);
    res.json({ ok: true });
  } catch (e) {
    res.status(500).json({ error: e.message });
  }
});

router.post('/send', async (req, res) => {
  try {
    const { key, skus: codes, audience, testPhone, force, overrides } = req.body || {};
    const cfg = wa.loadConfig();
    const co = cfg.companies[key];
    if (!co) return res.status(400).json({ error: 'Choose a template' });
    if (running) return res.status(409).json({ error: 'Another send is still running', jobId: running });

    const products = await wa.loadProducts();
    const resolved = wa.resolveExact(products, codes);
    const warnings = resolved.warnings;
    const skus = wa.withOverrides(resolved.skus, overrides || {});
    const tooLong = skus.filter((p) => wa.cardLength(p, cfg) > 160).map((p) => `${p.CODE} (${wa.cardLength(p, cfg)} chars)`);
    if (tooLong.length) return res.status(400).json({ error: `Card text over WhatsApp's 160-character limit: ${tooLong.join(', ')}. Shorten the item or offer text.` });
    if (warnings.length) return res.status(400).json({ error: `Some cards can't be sent: ${warnings.join('; ')}` });
    if (skus.length !== co.cards) return res.status(400).json({ error: `"${co.template}" needs exactly ${co.cards} cards — you have ${skus.length}` });
    if (new Set(skus.map((p) => p.CODE)).size !== skus.length) return res.status(400).json({ error: 'The same product is on two cards' });

    let recipients;
    if (testPhone) {
      const d = last10(testPhone);
      if (!validMobile(d)) return res.status(400).json({ error: 'Test number must be a 10-digit mobile' });
      recipients = [{ phone: d, name: '' }];
    } else {
      skipSyncAt = 0; // use the latest delivery results
      recipients = (await splitRecipients(audience, cfg)).list;
    }
    if (!recipients.length) return res.status(400).json({ error: 'No recipients match this audience (retailers with failed delivery are skipped)' });

    const { ok, failed } = await wa.prepareImages(skus, cfg);
    if (failed.length) return res.status(400).json({ error: failed.join('; ') });

    const job = {
      id: crypto.randomBytes(6).toString('hex'),
      key, template: co.template, label: co.label, skus: ok.map((p) => p.CODE),
      cards: ok.map((p) => ({ code: p.CODE, ...wa.cardValues(p) })),
      audience: testPhone ? { mode: 'test', phone: last10(testPhone) } : audience,
      test: !!testPhone,
      by: (req.user && (req.user.username || req.user.name || req.user.id)) || '',
      startedAt: new Date().toISOString(), finishedAt: null,
      total: recipients.length, sent: 0, failed: 0, skipped: 0, state: 'running', stop: false, error: '',
      results: [],
    };
    jobs.set(job.id, job);
    running = job.id;
    res.json(publicJob(job));

    wa.sendCampaign({
      key, skus: ok, recipients, force: !!force || !!testPhone, source: `admin:${job.by}`,
      shouldStop: () => job.stop,
      onProgress: (r, t) => {
        job.results.push({ ...r, at: Date.now() });
        Object.assign(job, t);
      },
    }).then(() => {
      job.state = job.stop ? 'stopped' : 'done';
    }).catch((e) => {
      job.state = 'error'; job.error = e.message;
    }).finally(() => {
      job.finishedAt = new Date().toISOString();
      running = null;
      try { saveJob(job); } catch (e) { console.error('[waPromotions] save job', e.message); }
    });
  } catch (e) {
    running = null;
    console.error('[waPromotions/send]', e);
    if (!res.headersSent) res.status(500).json({ error: e.message });
  }
});

router.get('/jobs', (req, res) => {
  const live = [...jobs.values()].map((j) => publicJob(j, false));
  const ids = new Set(live.map((j) => j.id));
  res.json([...live, ...loadJobHistory().filter((j) => !ids.has(j.id))]
    .sort((a, b) => String(b.startedAt).localeCompare(String(a.startedAt))).slice(0, 30));
});

router.get('/jobs/:id', (req, res) => {
  let job = jobs.get(req.params.id);
  if (!job && /^[a-f0-9]{12}$/.test(req.params.id)) {
    try { job = JSON.parse(fs.readFileSync(path.join(JOB_DIR, `${req.params.id}.json`), 'utf8')); } catch { /* none */ }
  }
  if (!job) return res.status(404).json({ error: 'Unknown job' });
  const st = deliveryStatuses(job.results.map((r) => r.messageId), job.startedAt);
  const results = job.results.map((r) => (r.messageId && st[r.messageId] ? { ...r, delivery: st[r.messageId].status, deliveryError: st[r.messageId].error } : r));
  const delivery = { sent: 0, delivered: 0, read: 0, failed: 0 };
  for (const r of results) if (r.status === 'sent') delivery[r.delivery || 'sent']++;
  res.json({ ...publicJob(job), results, delivery });
});

router.post('/jobs/:id/stop', (req, res) => {
  const job = jobs.get(req.params.id);
  if (!job || job.state !== 'running') return res.status(404).json({ error: 'No running job with that id' });
  job.stop = true;
  res.json({ ok: true });
});

module.exports = router;
