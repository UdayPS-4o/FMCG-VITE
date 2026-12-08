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

// Flow Start keywords: hi, hello, Balance?, ledger?
const START_RE = /^\s*(hi|hello|balance\??|ledger\??)\s*$/i;

const FLOW_API = 'http://127.0.0.1:3190';
const FLOW_KEY_FILE = path.join(__dirname, '..', '..', 'src', 'flow-api.key');

function flowKey() {
    try { return fs.readFileSync(FLOW_KEY_FILE, 'utf8').trim(); } catch { return ''; }
}

/** Ask flow-api for the party's bill list (same call the flow makes). */
function fetchBills(phone10) {
    return new Promise((resolve) => {
        const key = flowKey();
        if (!key) return resolve(null);
        const req = http.get(`${FLOW_API}/flow/bills?phone=${phone10}`, { headers: { 'x-flow-key': key }, timeout: 8000 }, (res) => {
            let s = '';
            res.on('data', (d) => (s += d));
            res.on('end', () => {
                try {
                    const j = JSON.parse(s);
                    resolve(res.statusCode === 200 && j.bills && j.bills.length ? j.bills : []);
                } catch { resolve(null); }
            });
        });
        req.on('timeout', () => req.destroy());
        req.on('error', () => resolve(null));
    });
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
    if (msg.kind === 'text' && START_RE.test(msg.value)) {
        evt = { type: 'interactive', interactiveType: 'button', body: MAIN_MENU.body, interactiveBody: MAIN_MENU.body, interactiveButtons: MAIN_MENU.buttons };
    } else if (msg.kind === 'tap' && msg.value === 'Ledger & Bill') {
        evt = { type: 'interactive', interactiveType: 'button', body: SUB_MENU.body, interactiveBody: SUB_MENU.body, interactiveButtons: SUB_MENU.buttons };
    } else if (msg.kind === 'tap' && msg.value === 'Bill') {
        const bills = await fetchBills(phone10);
        if (bills && bills.length) {
            evt = {
                type: 'interactive', interactiveType: 'list',
                body: BILL_LIST_BODY, interactiveBody: BILL_LIST_BODY,
                interactiveButtons: bills.map((b) => b.title),
            };
        } else {
            evt = { type: 'text', body: BILL_QUESTION };
        }
    }
    if (!evt) return;

    logWebhookEvent({ ...base, ...evt });
    console.log(`[FLOW MIRROR] ${phone10} "${msg.value}" → ${evt.body}`);
}

module.exports = { onInbound };
