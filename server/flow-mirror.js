'use strict';

/**
 * flow-mirror.js
 * ─────────────────────────────────────────────────────────────────────────────
 * The cxbot Flow Builder bot ("account_service") sends its menus straight from
 * cxbot, and cxbot never reports those sends to our webhook — no content and no
 * status callbacks. So the inbox showed the customer's taps but not the bot's
 * menus they were tapping on.
 *
 * This module rebuilds the bot's reply from the customer's message, using the
 * flow's fixed structure, and logs it as a message_outgoing event so the inbox
 * shows it. It is a MIRROR, not a delivery record: if the flow is edited in
 * cxbot, update MENUS below to match.
 *
 * Replies that flow-api sends itself (balance QR, ledger/bill PDFs) are already
 * logged by flow-api via [WA_OUTGOING], so they are not mirrored here.
 */

const fs = require('fs');
const path = require('path');
const http = require('http');

const MAIN_MENU = {
    body: 'Hi! What would you like to do?',
    buttons: ['Balance', 'Ledger & Bill'],
};
const SUB_MENU = {
    body: 'Choose an option:',
    buttons: ['Ledger FY 26-27', 'Ledger FY 25-26', 'Bill'],
};
const BILL_QUESTION = 'Please reply with your bill number (e.g. A-4930)';
const BILL_LIST_BODY = 'Tap a bill below to get its PDF:';

// Flow Start keywords: hi, hello, Balance?, ledger?, ledger, menu,
// hii, hiii, hey, hlo, ledger fy, ledger fy?, ledger fy ?, balance, bal
const START_RE = /^\s*(hi{1,3}|hello|hey|hlo|balance\??|bal|ledger\??|ledger fy ?\??|menu)\s*$/i;

const FLOW_API = 'http://127.0.0.1:3190';
const FLOW_KEY_FILE = path.join(__dirname, '..', '..', 'src', 'flow-api.key');

function flowKey() {
    try { return fs.readFileSync(FLOW_KEY_FILE, 'utf8').trim(); } catch { return ''; }
}

/** GET a flow-api endpoint; resolves { status, json } or null. */
function flowGet(pathAndQuery, timeout = 8000) {
    return new Promise((resolve) => {
        const key = flowKey();
        if (!key) return resolve(null);
        // x-flow-source: mirror keeps our own calls out of flow-api's "did cxbot call?" record.
        const req = http.get(`${FLOW_API}${pathAndQuery}`, { headers: { 'x-flow-key': key, 'x-flow-source': 'mirror' }, timeout }, (res) => {
            let s = '';
            res.on('data', (d) => (s += d));
            res.on('end', () => {
                try { resolve({ status: res.statusCode, json: JSON.parse(s) }); } catch { resolve(null); }
            });
        });
        req.on('timeout', () => req.destroy());
        req.on('error', () => resolve(null));
    });
}

/** Ask flow-api for the party's bill list (same call the flow makes). */
async function fetchBills(phone10, all = false) {
    const r = await flowGet(`/flow/bills?phone=${phone10}${all ? '&all=1' : ''}`);
    if (!r) return null;
    return r.status === 200 && r.json.bills && r.json.bills.length ? r.json.bills : [];
}

// ── Stock ──
// Only "stock?<CO>" (e.g. "Stock? Kk", "stock?KK", "stock kk") or "<CO> stock" does anything:
// flow-api checks the sender's number in output/company/<CO>.txt (or MAIN.txt)
// and sends that company's stock PDF, or a "not authorized" text.
// "stock" alone gets no reply, and no company list is shown to anyone.
const STOCK_WITH_CO_RE = /^\s*stock[\s?!.,:-]*([a-z0-9]{1,4})\s*$/i;
const CO_THEN_STOCK_RE = /^\s*([a-z0-9]{1,4})[\s?!.,:-]+stock[\s?!.]*$/i;
const COMPANY_DIR = path.join(__dirname, '..', '..', 'output', 'company');
const isCompany = (co) => co.toUpperCase() !== 'MAIN' && fs.existsSync(path.join(COMPANY_DIR, co.toUpperCase() + '.txt'));

// ── Dropped taps ──
// cxbot silently ignores a button tap when the customer's flow session has
// expired or they tap an older menu — no API call, no reply. After a tap (or a
// typed bill number) we wait, ask flow-api whether cxbot called the matching
// endpoint, and if not, send the answer ourselves. If cxbot did answer we do
// nothing, so nobody gets it twice.
const DROP_WAIT_MS = 15000;
const TAP_FALLBACK = {
    'Balance': { expect: '/balance', send: '/flow/balance?deliver=1' },
    'Ledger FY 26-27': { expect: '/ledger', send: '/flow/ledger?fy=this&deliver=1' },
    'Ledger FY 25-26': { expect: '/ledger', send: '/flow/ledger?fy=last&deliver=1' },
    'Bill': { expect: '/bills', send: '/flow/bills?deliver=1' },
};
// "A-8645", "a 8645", "A8645", "Bill ? A7527", "bill no A-7527"
const BILL_NO_RE = /^\s*(?:bill[\s?!.,:#-]*(?:(?:no|number)\b[\s?!.,:#-]*)?)?([a-z])\s*-?\s*0*(\d{1,6})[\s?.!]*$/i;

// ── Typed requests that are not cxbot keywords ──
// "Ledger FY 26-27", "ledger ?", "Ledge", "Balnace?" … cxbot matches keywords
// exactly, so these got no reply. The WHOLE message must be the request; any
// unknown word ("ledger check karo", "balance paid") leaves it to the staff.
const FILLER = new Set(['fy', 'pdf', 'please', 'pls', 'plz', 'sir']);
const YEAR = { '26-27': 'this', '2026-27': 'this', '2026-2027': 'this', '25-26': 'last', '2025-26': 'last', '2025-2026': 'last' };

/** True if a and b differ by at most one typo (insert, delete, replace, swap). */
function oneTypo(a, b) {
    if (a === b) return true;
    let i = 0;
    while (i < a.length && a[i] === b[i]) i++;
    const x = a.slice(i), y = b.slice(i);
    return x.slice(1) === y || x === y.slice(1) || x.slice(1) === y.slice(1)
        || (x.length > 1 && x[0] === y[1] && x[1] === y[0] && x.slice(2) === y.slice(2));
}

/** Typed text → the menu button it stands for (a TAP_FALLBACK key), or null. */
function typedRequest(text) {
    const words = text.toLowerCase().replace(/(\d)\s*[-/–]\s*(\d)/g, '$1-$2').split(/[\s?!.,:]+/).filter(Boolean);
    const first = words.shift();
    if (!first) return null;
    const rest = words.filter((w) => !FILLER.has(w));
    if (oneTypo(first, 'balance')) return rest.length ? null : 'Balance';
    if (!oneTypo(first, 'ledger')) return null;
    if (!rest.length) return 'Ledger FY 26-27';
    if (rest.length > 1 || !YEAR[rest[0]]) return null;
    return YEAR[rest[0]] === 'last' ? 'Ledger FY 25-26' : 'Ledger FY 26-27';
}

/** Wait, then: true if cxbot called `expectPath` for this phone since `since`. */
async function cxbotHandled(phone10, expectPath, since) {
    await new Promise((r) => setTimeout(r, DROP_WAIT_MS));
    const r = await flowGet(`/flow/recent?phone=${phone10}&since=${since}`);
    if (!r || r.status !== 200) return true; // can't tell → don't risk a double reply
    return (r.json.calls || []).some((c) => c.path === expectPath);
}

function inboundText(p) {
    const m = p.messages || {};
    if (m.type === 'text') return { kind: 'text', value: (m.text && m.text.body) || '' };
    if (m.type === 'interactive') {
        const iv = m.interactive || {};
        const r = (iv.text && (iv.text.button_reply || iv.text.list_reply)) || iv.button_reply || iv.list_reply;
        return { kind: 'tap', value: (r && r.title) || '' };
    }
    return null;
}

/**
 * Called for every webhook payload. Logs the mirrored bot reply, if any.
 * @param {object} p        webhook payload
 * @param {function} logWebhookEvent  whatsapp.js logger
 */
async function onInbound(p, logWebhookEvent) {
    if (!p || p.event !== 'message_received') return;
    const msg = inboundText(p);
    if (!msg) return;
    const recipient = String((p.contacts && p.contacts.recipient) || '').replace(/\D/g, '');
    if (recipient.length < 10) return;
    const to = '+' + (recipient.length === 10 ? '91' + recipient : recipient);
    const phone10 = recipient.slice(-10);
    const ts = (Number(p.messages && p.messages.timestamp) || Date.now()) + 1000;

    const base = {
        channel: 'whatsapp',
        event: 'message_outgoing',
        source: 'flow-mirror',
        messageId: null,
        to,
        name: (p.contacts && p.contacts.profileName) || null,
        status: 'sent',
        timestamp: ts,
    };

    let evt = null;
    const stockCo = msg.kind === 'text' && (msg.value.match(STOCK_WITH_CO_RE) || msg.value.match(CO_THEN_STOCK_RE));
    // The menu button this message stands for: a real tap, or the same request typed out.
    const request = msg.kind === 'tap' ? msg.value : typedRequest(msg.value);
    if (stockCo && isCompany(stockCo[1])) {
        // Not a flow keyword: send the PDF ourselves. flow-api logs the real
        // message ([WA_OUTGOING]) so nothing is mirrored here.
        const r = await flowGet(`/flow/stock?phone=${phone10}&company=${encodeURIComponent(stockCo[1])}&deliver=1`, 90000);
        console.log(`[FLOW MIRROR] ${phone10} "${msg.value}" → stock ${stockCo[1].toUpperCase()}: ${r ? r.status : 'no response'}`);
        return;
    }
    if (msg.kind === 'text' && START_RE.test(msg.value)) {
        evt = { type: 'interactive', interactiveType: 'button', body: MAIN_MENU.body, interactiveBody: MAIN_MENU.body, interactiveButtons: MAIN_MENU.buttons };
    } else if (msg.kind === 'tap' && msg.value === 'Ledger & Bill') {
        evt = { type: 'interactive', interactiveType: 'button', body: SUB_MENU.body, interactiveBody: SUB_MENU.body, interactiveButtons: SUB_MENU.buttons };
    } else if (TAP_FALLBACK[request]) {
        const fb = TAP_FALLBACK[request];
        const since = Date.now() - 5000; // cxbot may call flow-api before this webhook reaches us
        if (await cxbotHandled(phone10, fb.expect, since)) {
            if (request !== 'Bill') return; // flow-api logged the real reply
            // Mirror cxbot's bill list (cxbot sends it itself and never reports it).
            const bills = await fetchBills(phone10);
            evt = bills && bills.length
                ? { type: 'interactive', interactiveType: 'list', body: BILL_LIST_BODY, interactiveBody: BILL_LIST_BODY, interactiveButtons: bills.map((b) => b.title) }
                : { type: 'text', body: BILL_QUESTION };
        } else {
            const r = await flowGet(`${fb.send}&phone=${phone10}`, 90000);
            console.log(`[FLOW MIRROR] ${phone10} ${msg.kind} "${msg.value}" not answered by cxbot → ${request} sent by server: ${r ? r.status : 'no response'}`);
            return; // flow-api logs what it sent
        }
    } else if (msg.kind === 'text' && BILL_NO_RE.test(msg.value)) {
        // Typed bill number: answered by cxbot's "Question" node while in the flow,
        // or by our bill-list fallback above. Only the customer's own bills.
        const m = msg.value.match(BILL_NO_RE);
        const billNo = `${m[1].toUpperCase()}-${m[2]}`;
        const since = Date.now() - 5000;
        const bills = await fetchBills(phone10, true);
        if (!bills || !bills.some((b) => b.id === billNo)) return;
        if (await cxbotHandled(phone10, '/bill', since)) return;
        const r = await flowGet(`/flow/bill?phone=${phone10}&bill=${encodeURIComponent(billNo)}&deliver=1`, 90000);
        console.log(`[FLOW MIRROR] ${phone10} bill "${msg.value}" not handled by cxbot → sent by server: ${r ? r.status : 'no response'}`);
        return;
    }
    if (!evt) return;

    logWebhookEvent({ ...base, ...evt });
    console.log(`[FLOW MIRROR] ${phone10} "${msg.value}" → ${evt.body}`);
}

module.exports = { onInbound };
