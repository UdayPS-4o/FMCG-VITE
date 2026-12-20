/**
 * Retailer-app activity tracking (Order Now taps + live page activity).
 *
 *   POST /track                         event from the customer app (no auth needed)
 *   GET  /admin/activity/live           who is in the app right now, and on which page
 *   GET  /admin/activity/clicks?days=7  Order Now taps / product page opens, per retailer
 *   GET  /admin/activity/user?key=…     one retailer's recent timeline
 *
 * Identity of an event, in order of preference:
 *   1. the app session token (logged-in retailer)
 *   2. the ?phone= of a WhatsApp carousel link (or a ?r= ref in campaign-refs.json) —
 *      attribution only; tracking never logs anyone in
 *   3. an earlier identified event from the same device (devices.json)
 * Otherwise the event stays anonymous ("Unknown device").
 *
 * Events go to db/app/activity/<YYYY-MM-DD IST>.jsonl. Live state is in memory and
 * rebuilt from today's file on start.
 */

const express = require('express');
const fsp = require('fs').promises;
const fs = require('fs');
const path = require('path');
const appDb = require('../../db/app/appDb');
const { readDbf } = require('../../utils/dbfTable');

const DIR = path.join(__dirname, '../../db/app/activity');
const REFS_FILE = path.join(__dirname, '../../db/app/campaign-refs.json');
const DEVICES_FILE = path.join(DIR, 'devices.json');
const ONLINE_MS = 60 * 1000;          // heartbeat every 20 s → online if seen within 60 s
const LIVE_WINDOW_MS = 30 * 60 * 1000; // "recently active" list
const IST_MS = 5.5 * 60 * 60 * 1000;
const BOT_UA = /HeadlessChrome|bot\b|crawler|spider|Lighthouse|facebookexternalhit|WhatsApp\/|Vercel|preview/i;
const EVENTS = new Set(['page_view', 'heartbeat', 'product_open', 'add_to_cart', 'order_placed', 'leave', 'language']);

fs.mkdirSync(DIR, { recursive: true });

const istDay = (t = Date.now()) => new Date(t + IST_MS).toISOString().slice(0, 10);
const last10 = (v) => String(v || '').replace(/\D/g, '').slice(-10);
const clip = (v, n) => (v == null ? '' : String(v).slice(0, n));

function readJson(file, fallback) {
    try { return JSON.parse(fs.readFileSync(file, 'utf8')); } catch { return fallback; }
}

// ── Lookups ──────────────────────────────────────────────────────────────────
let refs = { mtime: 0, map: {} };
function getRef(r) {
    if (!r) return null;
    try {
        const m = fs.statSync(REFS_FILE).mtimeMs;
        if (m !== refs.mtime) refs = { mtime: m, map: readJson(REFS_FILE, {}) };
    } catch { return null; }
    return refs.map[r] || null;
}

const devices = readJson(DEVICES_FILE, {}); // deviceId → { party, name, phone }
let devicesDirty = false;
setInterval(() => {
    if (!devicesDirty) return;
    devicesDirty = false;
    fsp.writeFile(DEVICES_FILE, JSON.stringify(devices)).catch(e => console.error('[tracking] devices save', e.message));
}, 15000).unref();

let parties = { at: 0, byCode: new Map(), byPhone: new Map() };
async function getParties() {
    if (Date.now() - parties.at < 10 * 60 * 1000 && parties.byCode.size) return parties;
    try {
        const rows = await readDbf('CMPL');
        const byCode = new Map(), byPhone = new Map();
        for (const p of rows) {
            byCode.set(p.C_CODE, p);
            for (const f of [p.C_MOBILE, p.C_PHONE, p.WA_MOB]) {
                for (const n of String(f || '').split(/[,/]/)) {
                    const d = last10(n);
                    if (d.length === 10 && !byPhone.has(d)) byPhone.set(d, p);
                }
            }
        }
        parties = { at: Date.now(), byCode, byPhone };
    } catch (e) {
        console.error('[tracking] CMPL load failed', e.message);
    }
    return parties;
}

const sessionCache = new Map(); // token → { party, at }
async function partyForToken(token) {
    if (!token || token.length < 20) return null;
    const c = sessionCache.get(token);
    if (c && Date.now() - c.at < 5 * 60 * 1000) return c.party;
    let party = null;
    try {
        const s = await appDb.getSession(token);
        party = s ? s.party_code : null;
    } catch { /* ignore */ }
    sessionCache.set(token, { party, at: Date.now() });
    return party;
}

async function identify(ev, token) {
    const P = await getParties();
    const partyCode = await partyForToken(token);
    if (partyCode) {
        const p = P.byCode.get(partyCode);
        return { party: partyCode, name: p ? p.C_NAME : partyCode, phone: p ? last10(p.C_MOBILE || p.C_PHONE) : '', via: 'login' };
    }
    // ?phone= of a WhatsApp carousel link (attribution only)
    if (/^\d{10}$/.test(ev.ref || '')) {
        const p = P.byPhone.get(ev.ref);
        return { party: p ? p.C_CODE : '', name: p ? p.C_NAME : '', phone: ev.ref, via: 'link' };
    }
    const ref = getRef(ev.ref);
    if (ref && ref.phone) {
        const p = P.byPhone.get(last10(ref.phone));
        return {
            party: p ? p.C_CODE : '',
            name: p ? p.C_NAME : (ref.name || ''),
            phone: last10(ref.phone),
            via: 'link',
        };
    }
    const d = devices[ev.dev];
    if (d) return { ...d, via: 'device' };
    return null;
}

// ── Live state ───────────────────────────────────────────────────────────────
const live = new Map(); // key → snapshot
const keyFor = (who, dev) => (who && (who.party || who.phone)) || `dev:${dev}`;

function applyLive(e) {
    const key = keyFor(e.party || e.phone ? e : null, e.dev);
    let prev = live.get(key);
    if (!key.startsWith('dev:') && live.has(`dev:${e.dev}`)) {
        // device just got identified → fold its anonymous row into the retailer's row
        const anon = live.get(`dev:${e.dev}`);
        live.delete(`dev:${e.dev}`);
        if (!prev) prev = { ...anon, key };
    }
    prev = prev || { key, firstSeen: e.ts, pages: 0, devices: [] };
    const snap = {
        ...prev,
        party: e.party || prev.party || '',
        name: e.name || prev.name || '',
        phone: e.phone || prev.phone || '',
        lastSeen: e.ts,
        left: e.ev === 'leave',
        lang: e.lang || prev.lang || '',
    };
    if (!snap.devices.includes(e.dev)) snap.devices = [...snap.devices, e.dev].slice(-3);
    if (e.ev !== 'heartbeat' && e.ev !== 'leave') {
        snap.path = e.path; snap.code = e.code || ''; snap.pname = e.pname || ''; snap.title = e.title || '';
        snap.lastAction = e.ev;
    } else if (e.path && !snap.path) {
        snap.path = e.path;
    }
    if (e.ev === 'page_view') snap.pages = (prev.pages || 0) + 1;
    snap.ua = e.ua || prev.ua || '';
    live.set(key, snap);
}

function loadDay(day) {
    try {
        return fs.readFileSync(path.join(DIR, `${day}.jsonl`), 'utf8')
            .split('\n').filter(Boolean)
            .map(l => { try { return JSON.parse(l); } catch { return null; } })
            .filter(Boolean);
    } catch { return []; }
}

// Rebuild today's live state after a restart.
for (const e of loadDay(istDay())) applyLive(e);

// ── Router ───────────────────────────────────────────────────────────────────
module.exports = (router, { requireAdminJwtAuth }) => {
    // The app posts text/plain (no CORS preflight; also works for keepalive/beacon).
    router.post('/track', express.text({ type: '*/*', limit: '16kb' }), async (req, res) => {
        res.status(204).end();
        if (BOT_UA.test(req.headers['user-agent'] || '')) return; // link-preview bots / crawlers
        try {
            const raw = typeof req.body === 'string' ? JSON.parse(req.body || '{}') : (req.body || {});
            const list = Array.isArray(raw.events) ? raw.events.slice(0, 20) : [raw];
            const token = raw.token || (req.headers.authorization || '').replace(/^Bearer /, '');
            const lines = [];
            for (const ev of list) {
                if (!EVENTS.has(ev.ev) || !ev.dev) continue;
                const base = {
                    ts: Date.now(),
                    ev: ev.ev,
                    dev: clip(ev.dev, 40),
                    sid: clip(ev.sid, 40),
                    path: clip(ev.path, 200),
                    title: clip(ev.title, 80),
                    code: clip(ev.code, 20).toUpperCase(),
                    pname: clip(ev.pname, 80),
                    ref: clip(ev.ref, 20),
                    campaign: clip(ev.campaign, 30),
                    landing: !!ev.landing,
                    qty: clip(ev.qty, 30),
                    lang: clip(ev.lang, 12),
                    ua: clip(req.headers['user-agent'], 160),
                };
                const who = await identify(base, token);
                if (who) {
                    base.party = who.party; base.name = who.name; base.phone = who.phone; base.via = who.via;
                    if (who.via !== 'device') {
                        const cur = devices[base.dev];
                        if (!cur || cur.party !== who.party || cur.phone !== who.phone) {
                            devices[base.dev] = { party: who.party, name: who.name, phone: who.phone };
                            devicesDirty = true;
                        }
                    }
                }
                applyLive(base);
                if (base.ev !== 'heartbeat') lines.push(JSON.stringify(base));
            }
            if (lines.length) await fsp.appendFile(path.join(DIR, `${istDay()}.jsonl`), lines.join('\n') + '\n');
        } catch (e) {
            console.error('[tracking] bad event', e.message);
        }
    });

    router.get('/admin/activity/live', requireAdminJwtAuth, (req, res) => {
        const now = Date.now();
        const rows = [...live.values()]
            .filter(s => now - s.lastSeen < LIVE_WINDOW_MS)
            .map(s => ({ ...s, online: !s.left && now - s.lastSeen < ONLINE_MS, idleSec: Math.round((now - s.lastSeen) / 1000) }))
            .sort((a, b) => (b.online - a.online) || (b.lastSeen - a.lastSeen));
        res.json({ now, online: rows.filter(r => r.online).length, rows });
    });

    router.get('/admin/activity/clicks', requireAdminJwtAuth, (req, res) => {
        const days = Math.min(Math.max(parseInt(req.query.days, 10) || 7, 1), 60);
        const byKey = new Map();
        const langOf = new Map(); // latest language seen per person
        for (let i = days - 1; i >= 0; i--) {
            for (const e of loadDay(istDay(Date.now() - i * 86400000))) {
                const key = keyFor(e.party || e.phone ? e : null, e.dev);
                if (e.lang) langOf.set(key, e.lang);
                if (!['product_open', 'add_to_cart', 'order_placed'].includes(e.ev)) continue;
                const g = byKey.get(key) || { key, party: '', name: '', phone: '', taps: 0, opens: 0, carts: 0, orders: 0, lastAt: 0, events: [] };
                g.party = e.party || g.party; g.name = e.name || g.name; g.phone = e.phone || g.phone;
                if (e.ev === 'product_open') { g.opens++; if (e.landing) g.taps++; }
                if (e.ev === 'add_to_cart') g.carts++;
                if (e.ev === 'order_placed') g.orders++;
                g.lastAt = Math.max(g.lastAt, e.ts);
                g.events.push({ ts: e.ts, ev: e.ev, code: e.code, pname: e.pname, campaign: e.campaign, landing: !!e.landing, qty: e.qty });
                byKey.set(key, g);
            }
        }
        const rows = [...byKey.values()]
            .map(g => ({ ...g, lang: (live.get(g.key) || {}).lang || langOf.get(g.key) || '', events: g.events.sort((a, b) => b.ts - a.ts).slice(0, 50) }))
            .sort((a, b) => b.lastAt - a.lastAt);
        res.json({
            days,
            totals: {
                people: rows.length,
                identified: rows.filter(r => r.party || r.phone).length,
                taps: rows.reduce((s, r) => s + r.taps, 0),
                opens: rows.reduce((s, r) => s + r.opens, 0),
            },
            rows,
        });
    });

    router.get('/admin/activity/user', requireAdminJwtAuth, (req, res) => {
        const key = String(req.query.key || '');
        const days = Math.min(Math.max(parseInt(req.query.days, 10) || 3, 1), 30);
        const out = [];
        for (let i = days - 1; i >= 0; i--) {
            for (const e of loadDay(istDay(Date.now() - i * 86400000))) {
                if (keyFor(e.party || e.phone ? e : null, e.dev) === key) {
                    out.push({ ts: e.ts, ev: e.ev, lang: e.lang, path: e.path, title: e.title, code: e.code, pname: e.pname, landing: e.landing, via: e.via });
                }
            }
        }
        res.json(out.sort((a, b) => b.ts - a.ts).slice(0, 200));
    });
};
