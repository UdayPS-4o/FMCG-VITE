/**
 * server/routes/app/index.js
 *
 * All routes for the user-facing ordering app.
 * Mounted at /api/app in server/app.js
 *
 * Auth strategy:
 *   - DBF (CMPL.json) is the source of truth for party identity.
 *   - SQLite (appDb) stores ONLY password hash + mustChangePassword flag.
 *   - On first login of a party code that isn't in SQLite yet → auto-register
 *     with temp password "1234" and mustChangePassword = true.
 *   - A session token (random hex) is issued and stored in app_sessions table.
 *   - Token must be sent in Authorization header as "Bearer <token>" for
 *     protected routes.
 */

const express = require('express');
const router = express.Router();
const fs = require('fs').promises;
const path = require('path');
const crypto = require('crypto');
const bcrypt = require('bcrypt');
const axios = require('axios');
const cheerio = require('cheerio');
const { transliterate } = require('transliteration');

const { staffFromToken, hasAnyAccess, bearerToken } = require('../../middleware/staffAuth');
const { getDbfData, ensureDirectoryExistence } = require('../utilities');
const appDb = require('../../db/app/appDb');
const { readDbf, dbfPath } = require('../../utils/dbfTable');
const brandAuto = require('../../utils/brandAutoAssign');

const BCRYPT_ROUNDS = 10;
const TEMP_PASSWORD = '1234';
const SESSION_DAYS = 30;

/**
 * Admin middleware — validates the main CMS JWT token (sent by the admin dashboard).
 * The /api/app routes are mounted BEFORE the global middleware, so admin routes
 * need their own JWT check.
 */
const ADMIN_PARTY_CODES = ['ADMIN', '8081121020'];

/**
 * Allows dashboard staff who are Admin or have one of the given accesses, and
 * app sessions of the admin party codes (mobile admin login).
 */
const requireAppAdmin = (...allowed) => async (req, res, next) => {
    const token = bearerToken(req);
    if (!token) return res.status(401).json({ error: 'No token provided' });

    try {
        const user = await staffFromToken(token);
        if (user) {
            if (!hasAnyAccess(user, allowed)) return res.status(403).json({ error: 'Admin access required' });
            req.user = user;
            return next();
        }

        const session = await appDb.getSession(token);
        if (session && ADMIN_PARTY_CODES.includes(session.party_code)) return next();
        return res.status(401).json({ error: 'Admin access required' });
    } catch (err) {
        console.error('[requireAppAdmin] auth check failed:', err);
        return res.status(401).json({ error: 'Auth check failed' });
    }
};

const requireAdminJwtAuth = requireAppAdmin('App Orders', 'App Schemes', 'App Listings');

// Initialise SQLite tables on startup
appDb.initDb().then(() => {
    console.log('[app] appDb initialised');
    // Clean up stale sessions periodically
    appDb.deleteExpiredSessions().catch(console.error);
    setInterval(() => appDb.deleteExpiredSessions().catch(console.error), 60 * 60 * 1000);
    // Brand auto-allocation: once shortly after start, then daily (new SKUs are
    // also picked up when the product cache sees PMPL change).
    brandAuto.scheduleBrandAutoAssign({ delayMs: 2 * 60 * 1000, force: true });
    setInterval(() => brandAuto.scheduleBrandAutoAssign({ delayMs: 0, force: true }), 24 * 60 * 60 * 1000);
}).catch(console.error);

// ── Helpers ──────────────────────────────────────────────────────────────────

/**
 * Load CMPL parties from cached JSON (DBF is source of truth).
 * Returns an array of party objects.
 */
const getCmplParties = async () => {
    try {
        return await readDbf('CMPL');
    } catch (e) {
        console.error('[app] Failed to load CMPL.json, falling back to DBF');
        const dbfPath = path.join(process.env.DBF_FOLDER_PATH, 'data', 'CMPL.DBF');
        return getDbfData(dbfPath);
    }
};

/**
 * Find a party in CMPL by code, mobile, or phone.
 * Returns the party object or null.
 */
const findPartyByLoginId = (parties, loginId) => {
    const id = loginId.trim().toUpperCase();
    const exact = parties.find(p =>
        (p.C_CODE && p.C_CODE.toUpperCase() === id) ||
        (p.C_MOBILE && p.C_MOBILE.trim() === loginId.trim()) ||
        (p.C_PHONE && p.C_PHONE.trim() === loginId.trim())
    );
    if (exact) return exact;

    // The app sends mobiles as 10 digits; match stored numbers written as
    // "98765-43210", "09876543210" or "9876543210,9123456789" too.
    const digits = loginId.replace(/\D/g, '');
    if (digits.length !== 10) return null;
    const hasMobile = (v) => String(v || '').split(/[,/]/)
        .some(n => n.replace(/\D/g, '').slice(-10) === digits);
    return parties.find(p => hasMobile(p.C_MOBILE) || hasMobile(p.C_PHONE)) || null;
};

/**
 * Generate a secure random session token.
 */
const generateToken = () => crypto.randomBytes(32).toString('hex');

/**
 * Auth middleware — validates Bearer token from Authorization header.
 * Attaches `req.appPartyCode` and `req.appParty` (from CMPL) on success.
 */
const requireAppAuth = async (req, res, next) => {
    const auth = req.headers['authorization'] || '';
    const token = auth.startsWith('Bearer ') ? auth.slice(7) : null;
    if (!token) return res.status(401).json({ error: 'No token provided' });

    try {
        const session = await appDb.getSession(token);
        if (!session) return res.status(401).json({ error: 'Invalid or expired session' });

        req.appPartyCode = session.party_code;

        // Attach party info from CMPL
        const parties = await getCmplParties();
        req.appParty = parties.find(p => p.C_CODE === session.party_code) || null;

        next();
    } catch (err) {
        console.error('[app] Auth error:', err);
        res.status(500).json({ error: 'Auth check failed' });
    }
};

// ── Auth Routes ──────────────────────────────────────────────────────────────

const otpCache = new Map();


/**
 * POST /api/app/login
 * Body: { loginId, password }
 *   loginId can be party code (C_CODE), mobile (C_MOBILE), or phone (C_PHONE)
 *
 * Flow:
 *   1. Look up party in CMPL (DBF) — reject if not found
 *   2. Look up in SQLite — if not found, auto-register with temp password "1234"
 *   3. Verify password hash
 *   4. Issue session token
 *   5. Return { success, token, user, mustChangePassword }
 */
router.post('/login', async (req, res) => {
    const { loginId, password } = req.body;
    if (!loginId || !password) {
        return res.status(400).json({ error: 'loginId and password are required' });
    }

    try {
        // Step 1: Verify party exists in DBF
        const parties = await getCmplParties();
        let party = findPartyByLoginId(parties, loginId);

        // Admin bypass
        if (!party && loginId.toUpperCase() === 'ADMIN') {
            party = {
                C_CODE: 'ADMIN',
                C_NAME: 'Administrator',
                C_MOBILE: '9999999999',
                C_PHONE: '',
                C_ADD1: 'Admin System',
                C_ADD2: '',
                C_PLACE: '',
                C_GST: '',
                GSTNO: ''
            };
        }

        if (!party) {
            return res.status(401).json({ error: 'Party not found. Please contact your administrator.' });
        }

        const partyCode = party.C_CODE;

        // Step 2: Look up in SQLite
        let dbUser = await appDb.getUserByPartyCode(partyCode);

        if (!dbUser) {
            // Auto-register with temp password
            const tempHash = await bcrypt.hash(TEMP_PASSWORD, BCRYPT_ROUNDS);
            dbUser = await appDb.createUser(partyCode, tempHash, 1);
            dbUser = await appDb.getUserByPartyCode(partyCode); // re-fetch full row
        }

        // Step 3: Verify password
        const valid = await bcrypt.compare(password, dbUser.password_hash);
        if (!valid) {
            return res.status(401).json({ error: 'Incorrect password' });
        }

        // Step 4: Create session
        const token = generateToken();
        const expiresAt = new Date(Date.now() + SESSION_DAYS * 24 * 60 * 60 * 1000)
            .toISOString()
            .replace('T', ' ')
            .split('.')[0];
        await appDb.createSession(partyCode, token, expiresAt);

        // Step 5: Return response
        return res.json({
            success: true,
            token,
            mustChangePassword: dbUser.must_change_pass === 1,
            user: {
                partyCode,
                name: party.C_NAME,
                mobile: party.C_MOBILE || party.C_PHONE || '',
                address: [party.C_ADD1, party.C_ADD2, party.C_PLACE].filter(Boolean).join(', '),
                gst: party.C_GST || party.GSTNO || '',
            }
        });
    } catch (err) {
        console.error('[app/login]', err);
        res.status(500).json({ error: 'Login failed' });
    }
});

/**
 * POST /api/app/request-otp
 * Body: { loginId }
 */
router.post('/request-otp', async (req, res) => {
    const { loginId } = req.body;
    if (!loginId) return res.status(400).json({ error: 'Mobile number or party code is required' });

    try {
        const parties = await getCmplParties();
        let party = findPartyByLoginId(parties, loginId);

        // Admin bypass
        if (!party && loginId.toUpperCase() === 'ADMIN') {
            party = {
                C_CODE: 'ADMIN',
                C_NAME: 'Administrator',
                C_MOBILE: '9999999999',
                C_PHONE: '',
                C_ADD1: 'Admin System',
                C_ADD2: '',
                C_PLACE: '',
                C_GST: '',
                GSTNO: ''
            };
        }

        if (!party) {
            return res.status(404).json({ error: 'User not found in the system' });
        }

        if (loginId.toUpperCase() === 'ADMIN') {
            const otp = '1234';
            const expiresAt = Date.now() + 5 * 60 * 1000; // 5 mins
            otpCache.set(loginId, { otp, expiresAt, partyCode: 'ADMIN' });
            return res.json({ success: true, message: `OTP sent to Admin` });
        }

        // Get mobile number
        let mobileStr = party.C_MOBILE || party.C_PHONE || party.WA_MOB || '';
        mobileStr = mobileStr.replace(/\D/g, ''); // Extract digits only

        if (mobileStr.length < 10) {
            return res.status(400).json({ error: 'Valid mobile number not found for this party' });
        }

        // Take last 10 digits
        if (mobileStr.length > 10) mobileStr = mobileStr.slice(-10);

        const otp = Math.floor(1000 + Math.random() * 9000).toString();
        const expiresAt = Date.now() + 5 * 60 * 1000; // 5 mins

        otpCache.set(loginId, { otp, expiresAt, partyCode: party.C_CODE });

        // Send OTP via the AOC WhatsApp API — failure is non-fatal
        try {
            const recipientNumber = `+91${mobileStr}`;
            const aocPayload = {
                from: process.env.AOC_WA_FROM || '+15554884507',
                campaignName: process.env.AOC_WA_CAMPAIGN || 'invoice-notification',
                to: recipientNumber,
                type: 'template',
                templateName: 'app',
                language: { code: 'en' },
                otp: otp,
                components: {
                    body: {
                        params: [
                            otp
                        ],
                    },
                    button: {
                        params: [
                            otp
                        ]
                    }
                },
            };

            await axios.post(
                process.env.AOC_WA_API_URL || 'https://api.aoc-portal.com/v1/whatsapp',
                aocPayload,
                {
                    headers: {
                        'apikey': process.env.AOC_WA_API_KEY || '',
                        'Content-Type': 'application/json',
                    },
                    timeout: 30000,
                }
            );
        } catch (smsErr) {
            // WhatsApp API is down — log OTP to server console for manual lookup
            console.warn('[app/request-otp] WhatsApp API failed — OTP for', loginId, ':', otp, '| Error:', smsErr.message);
            if (smsErr.response) {
                console.warn('[app/request-otp] API Response:', JSON.stringify(smsErr.response.data));
            }
        }

        res.json({ success: true, message: `OTP sent to mobile ending in ******${mobileStr.slice(-4)}` });
    } catch (err) {
        console.error('[app/request-otp]', err);
        res.status(500).json({ error: err.message || 'Failed to request OTP' });
    }
});

/**
 * POST /api/app/verify-otp
 * Body: { loginId, otp }
 */
router.post('/verify-otp', async (req, res) => {
    const { loginId, otp } = req.body;
    if (!loginId || !otp) return res.status(400).json({ error: 'loginId and otp are required' });

    try {
        const cached = otpCache.get(loginId);
        if (!cached) return res.status(400).json({ error: 'OTP expired or invalid' });
        if (Date.now() > cached.expiresAt) {
            otpCache.delete(loginId);
            return res.status(400).json({ error: 'OTP has expired' });
        }
        if (cached.otp !== otp) {
            return res.status(400).json({ error: 'Incorrect OTP' });
        }

        const partyCode = cached.partyCode;
        otpCache.delete(loginId);

        // Get party info
        const parties = await getCmplParties();
        let party = parties.find(p => p.C_CODE === partyCode);

        // Admin bypass
        if (!party && partyCode.toUpperCase() === 'ADMIN') {
            party = {
                C_CODE: 'ADMIN',
                C_NAME: 'Administrator',
                C_MOBILE: '9999999999',
                C_PHONE: '',
                C_ADD1: 'Admin System',
                C_ADD2: '',
                C_PLACE: '',
                C_GST: '',
                GSTNO: ''
            };
        }

        if (!party) return res.status(404).json({ error: 'Party not found' });

        // Lookup in SQLite
        let dbUser = await appDb.getUserByPartyCode(partyCode);
        if (!dbUser) {
            const tempHash = await bcrypt.hash(TEMP_PASSWORD, BCRYPT_ROUNDS);
            await appDb.createUser(partyCode, tempHash, 1);
            dbUser = await appDb.getUserByPartyCode(partyCode);
        }

        // Create session
        const token = generateToken();
        const expiresAtDb = new Date(Date.now() + SESSION_DAYS * 24 * 60 * 60 * 1000)
            .toISOString()
            .replace('T', ' ')
            .split('.')[0];
        await appDb.createSession(partyCode, token, expiresAtDb);

        return res.json({
            success: true,
            token,
            mustChangePassword: dbUser.must_change_pass === 1,
            user: {
                partyCode,
                name: party.C_NAME,
                mobile: party.C_MOBILE || party.C_PHONE || '',
                address: [party.C_ADD1, party.C_ADD2, party.C_PLACE].filter(Boolean).join(', '),
                gst: party.C_GST || party.GSTNO || '',
            }
        });
    } catch (err) {
        console.error('[app/verify-otp]', err);
        res.status(500).json({ error: 'Failed to verify OTP' });
    }
});

/**
 * GET /api/app/identify-by-phone?phone=XXXXXXXXXX
 *
 * WhatsApp deep-link auto-login.
 * When the server sends a catalogue link to a customer via WhatsApp it can embed
 * their number in the URL: /product/MK007?phone=9876543210
 * The frontend calls this endpoint — no password required, because the link was
 * delivered to the customer's own WhatsApp account (trusted channel).
 *
 * Returns the same shape as /verify-otp so the frontend can reuse the same
 * login() call.
 */
router.get('/identify-by-phone', async (req, res) => {
    let { phone } = req.query;
    if (!phone) return res.status(400).json({ error: 'phone is required' });

    // Normalise: strip non-digits, take last 10 digits
    phone = String(phone).replace(/\D/g, '');
    if (phone.length > 10) phone = phone.slice(-10);
    if (phone.length < 10) return res.status(400).json({ error: 'Invalid phone number' });

    try {
        const parties = await getCmplParties();

        // Match against C_MOBILE or C_PHONE (normalize each to last 10 digits)
        const normalize = (str) => {
            if (!str) return '';
            const digits = String(str).replace(/\D/g, '');
            return digits.length >= 10 ? digits.slice(-10) : digits;
        };

        const party = parties.find(p =>
            normalize(p.C_MOBILE) === phone ||
            normalize(p.C_PHONE) === phone ||
            normalize(p.WA_MOB) === phone
        );

        if (!party) {
            return res.status(404).json({ error: 'Phone number not registered' });
        }

        const partyCode = party.C_CODE;

        // Auto-register in SQLite if first time (same as normal login flow)
        let dbUser = await appDb.getUserByPartyCode(partyCode);
        if (!dbUser) {
            const tempHash = await bcrypt.hash(TEMP_PASSWORD, BCRYPT_ROUNDS);
            await appDb.createUser(partyCode, tempHash, 1);
            dbUser = await appDb.getUserByPartyCode(partyCode);
        }

        // Issue a session token (1 day shorter than normal — 29 days)
        const token = generateToken();
        const expiresAt = new Date(Date.now() + (SESSION_DAYS - 1) * 24 * 60 * 60 * 1000)
            .toISOString()
            .replace('T', ' ')
            .split('.')[0];
        await appDb.createSession(partyCode, token, expiresAt);

        // Check for a pending WhatsApp Commerce cart (one-shot: read + delete)
        let waCart = null;
        try {
            waCart = await appDb.getAndDeleteWaCart(phone);
            if (waCart) console.log(`[app/identify-by-phone] Found ${waCart.length} pending WA cart items for ${partyCode}`);
        } catch (cartErr) {
            console.error('[app/identify-by-phone] waCart fetch error:', cartErr);
        }

        console.log(`[app/identify-by-phone] Auto-login for ${partyCode} via WhatsApp link`);

        return res.json({
            success: true,
            token,
            mustChangePassword: false, // skip change-password screen for WA logins
            waCart,                    // [{code, qty, price}] or null
            user: {
                partyCode,
                name: party.C_NAME,
                mobile: party.C_MOBILE || party.C_PHONE || phone,
                address: [party.C_ADD1, party.C_ADD2, party.C_PLACE].filter(Boolean).join(', '),
                gst: party.C_GST || party.GSTNO || '',
            }
        });
    } catch (err) {
        console.error('[app/identify-by-phone]', err);
        res.status(500).json({ error: 'Identification failed' });
    }
});

/**
 * POST /api/app/wa-cart
 * Internal endpoint — called by api-server.js when a WhatsApp Commerce order
 * is received (type:"order" webhook). Saves the ordered items so they appear
 * in the customer's cart when they next open the app.
 * Body: { phone, items: [{code, qty, price}], secret }
 */
router.post('/wa-cart', async (req, res) => {
    // DISABLED: WhatsApp orders are now directly persisted to orders.json 
    // and should no longer be appended to the user's app cart.
    return res.json({ success: true, count: 0, message: 'Cart sync disabled' });
});


/**
 * PATCH /api/app/change-password
 * Headers: Authorization: Bearer <token>
 * Body: { currentPassword, newPassword }
 */
/**
 * GET /api/app/wa-cart
 * Auth required. Called by the client on startup to sync any pending
 * WhatsApp Commerce order items into the app cart. One-shot: deleted after read.
 */
router.get('/wa-cart', requireAppAuth, async (req, res) => {
    try {
        const party = req.appParty;
        if (!party) return res.json({ waCart: null });
        const normalize = (str) => {
            if (!str) return '';
            const digits = String(str).replace(/\D/g, '');
            return digits.length >= 10 ? digits.slice(-10) : digits;
        };
        const phone = normalize(party.C_MOBILE || party.C_PHONE || party.WA_MOB);
        if (!phone) return res.json({ waCart: null });
        const items = await appDb.getAndDeleteWaCart(phone);
        if (items) console.log(`[app/wa-cart] Returning ${items.length} pending items for ${req.appPartyCode}`);
        res.json({ waCart: items });
    } catch (err) {
        console.error('[app/wa-cart] GET error:', err);
        res.status(500).json({ error: 'Failed to fetch cart' });
    }
});

router.patch('/change-password', requireAppAuth, async (req, res) => {

    const { currentPassword, newPassword } = req.body;
    if (!currentPassword || !newPassword) {
        return res.status(400).json({ error: 'currentPassword and newPassword are required' });
    }
    if (newPassword.length < 4) {
        return res.status(400).json({ error: 'New password must be at least 4 characters' });
    }

    try {
        const dbUser = await appDb.getUserByPartyCode(req.appPartyCode);
        if (!dbUser) return res.status(404).json({ error: 'User not found' });

        const valid = await bcrypt.compare(currentPassword, dbUser.password_hash);
        if (!valid) return res.status(401).json({ error: 'Current password is incorrect' });

        const newHash = await bcrypt.hash(newPassword, BCRYPT_ROUNDS);
        await appDb.updatePassword(req.appPartyCode, newHash);

        res.json({ success: true, message: 'Password changed successfully' });
    } catch (err) {
        console.error('[app/change-password]', err);
        res.status(500).json({ error: 'Failed to change password' });
    }
});

/**
 * POST /api/app/logout
 * Headers: Authorization: Bearer <token>
 */
router.post('/logout', async (req, res) => {
    const auth = req.headers['authorization'] || '';
    const token = auth.startsWith('Bearer ') ? auth.slice(7) : null;
    if (token) {
        await appDb.deleteSession(token).catch(console.error);
    }
    res.json({ success: true });
});

/**
 * GET /api/app/me
 * Returns current user info from CMPL (validates session).
 */
router.get('/me', requireAppAuth, async (req, res) => {
    const dbUser = await appDb.getUserByPartyCode(req.appPartyCode);
    const party = req.appParty;

    // Balance
    let currentBalance = '';
    try {
        const balancePath = require('path').resolve(__dirname, '../../db', 'balance.json');
        const balanceData = require('fs').readFileSync(balancePath, 'utf8');
        const parsed = JSON.parse(balanceData);
        if (parsed.data && Array.isArray(parsed.data)) {
            const partyBal = parsed.data.find(b => b.partycode === req.appPartyCode);
            if (partyBal && partyBal.result) {
                // partyBal.result might be "123.45678 CR"
                const parts = partyBal.result.toString().trim().split(' ');
                if (parts.length >= 1) {
                    const num = parseFloat(parts[0]);
                    const suffix = parts.slice(1).join(' ');
                    currentBalance = `₹${isNaN(num) ? parts[0] : num.toLocaleString('en-IN', { minimumFractionDigits: 2, maximumFractionDigits: 2 })} ${suffix}`.trim();
                } else {
                    currentBalance = partyBal.result;
                }
            }
        }
    } catch (e) {
        console.error('Failed to read balance for user', e);
    }

    // Identify mobile number, falling back carefully
    let mobileStr = party?.WA_MOB || party?.C_PHONE || party?.C_MOBILE || '';
    if (mobileStr && isNaN(parseInt(mobileStr.replace(/\D/g, '')))) {
        mobileStr = party?.C_PHONE || '';
    }

    res.json({
        partyCode: req.appPartyCode,
        name: party?.C_NAME || '',
        mobile: mobileStr,
        address: party ? [party.C_ADD1, party.C_ADD2, party.C_PLACE].filter(Boolean).join(', ') : '',
        gst: party?.C_GST || party?.GSTNO || '',
        balance: currentBalance,
        mustChangePassword: dbUser ? dbUser.must_change_pass === 1 : false,
    });
});

// ── Ledger Route ──────────────────────────────────────────────────────────────

/**
 * GET /api/app/ledger
 * Returns the latest 10 ledger transactions for the logged-in user.
 */
router.get('/ledger', requireAppAuth, async (req, res) => {
    try {
        const partyCode = req.appPartyCode;

        const DBF_FOLDER_PATH = process.env.DBF_FOLDER_PATH;
        let cashData = [];
        try {
            cashData = await readDbf('CASH', { where: { C_CODE: partyCode } });
        } catch (error) {
            console.error('Error reading CASH.json:', error);
            return res.status(500).json({ message: 'Error loading ledger data.' });
        }

        // Filter cash data for the selected party
        let filteredData = cashData.filter(item => item.C_CODE === partyCode && item.DATE);

        // Sort by date descending (latest first)
        filteredData.sort((a, b) => new Date(b.DATE) - new Date(a.DATE));

        // Format the top 100 entries (we'll send 100 in case they want more, or just send them all and let frontend slice)
        const processedData = filteredData.map(item => {
            const cr = parseFloat(item.CR) || 0;
            const dr = parseFloat(item.DR) || 0;
            const itemDate = new Date(item.DATE);
            const day = String(itemDate.getDate()).padStart(2, '0');
            const month = String(itemDate.getMonth() + 1).padStart(2, '0');
            const year = itemDate.getFullYear();

            return {
                date: `${day}-${month}-${year}`,
                originalDate: item.DATE,
                narration: item.REMARK || '',
                book: item.VR || '',
                cr: cr,
                dr: dr,
                amount: cr > 0 ? cr : dr,
                type: cr > 0 ? 'CR' : 'DR'
            };
        });

        res.json({ success: true, data: processedData });
    } catch (error) {
        console.error('Error generating app ledger:', error);
        res.status(500).json({ message: 'Failed to generate ledger' });
    }
});

// ── Products Cache (file-change based) ───────────────────────────────────────
let _productsCache = null;
let _productBrandMapCache = null;
let _lastCheckTime = 0;
let _lastFileMtimes = {};
const MIN_CHECK_INTERVAL = 60 * 1000; // check file changes at most once per minute

const _sourceFiles = () => [
    dbfPath('PMPL'),
    dbfPath('BILLDTL'),
    dbfPath('PURDTL'),
    dbfPath('TRANSFER'),
    path.join(__dirname, '../../db/godown.json'),
];

async function _haveSourceFilesChanged() {
    const files = _sourceFiles();
    for (const file of files) {
        try {
            const stat = await fs.stat(file);
            const mtime = stat.mtime.getTime();
            if (!_lastFileMtimes[file] || _lastFileMtimes[file] !== mtime) {
                return true;
            }
        } catch { return true; } // file missing = treat as changed
    }
    return false;
}

async function _snapshotMtimes() {
    const files = _sourceFiles();
    for (const file of files) {
        try {
            const stat = await fs.stat(file);
            _lastFileMtimes[file] = stat.mtime.getTime();
        } catch { /* ignore */ }
    }
}

async function getEnrichedProducts() {
    const now = Date.now();

    // If cache exists and we checked recently, skip file-stat check entirely
    if (_productsCache && now - _lastCheckTime < MIN_CHECK_INTERVAL) {
        return { jsonData: _productsCache, productBrandMap: _productBrandMapCache };
    }

    // Check if source files actually changed
    const changed = await _haveSourceFilesChanged();
    _lastCheckTime = now;

    if (_productsCache && !changed) {
        return { jsonData: _productsCache, productBrandMap: _productBrandMapCache };
    }

    console.log(`[app/products] Source files changed, rebuilding cache...`);

    let jsonData;
    try {
        jsonData = await readDbf('PMPL');
    } catch (e) {
        const dbfPath = path.join(process.env.DBF_FOLDER_PATH, 'data', 'PMPL.DBF');
        jsonData = await getDbfData(dbfPath);
    }

    const stockRouter = require('../stock');
    const stockData = await stockRouter.calculateCurrentStock();

    jsonData = jsonData.map(p => {
        const itemStock = stockData[p.CODE] || {};
        const totalStock = Object.values(itemStock).reduce((sum, qty) => sum + (qty || 0), 0);
        return { ...p, stock: totalStock };
    });

    jsonData = jsonData.filter(p => p.stock > 0 && p.PRODUCT && p.PRODUCT.trim() !== '');

    const productBrandsList = await appDb.getProductBrands().catch(() => []);
    const productBrandMap = {};
    productBrandsList.forEach(pb => {
        if (pb.basepack_code && pb.brand_code) {
            productBrandMap[String(pb.basepack_code).trim()] = String(pb.brand_code).trim();
        }
    });

    _productsCache = jsonData;
    _productBrandMapCache = productBrandMap;
    await _snapshotMtimes();
    console.log(`[app/products] Cache ready: ${jsonData.length} in-stock products`);
    brandAuto.scheduleBrandAutoAssign(); // runs only if PMPL itself changed
    return { jsonData, productBrandMap };
}

/**
 * getProductsWithImages()
 *
 * Returns the full enriched product list WITH image_url and brand_name already
 * attached — the same enrichment the /products route applies per-request.
 * Used by both the /products handler and the Facebook feed builder so they
 * always agree on which products have images.
 */
async function getProductsWithImages() {
    const { jsonData, productBrandMap } = await getEnrichedProducts();

    const [productImages, productMeta, baseBrands, customBrands] = await Promise.all([
        appDb.getAllProductImages().catch(() => []),
        appDb.getAllProductMeta().catch(() => []),
        appDb.getAllBrands().catch(() => []),
        appDb.getAllCustomBrands().catch(() => []),
    ]);

    const metaMap = {};
    productMeta.forEach(m => { metaMap[m.product_code] = m; });

    // brand_code -> brand_desc, same merge rule as GET /api/app/brands
    // (brands_custom overrides the base brands table by brand_code).
    const brandNameMap = {};
    baseBrands.forEach(b => { if (b.brand_code) brandNameMap[b.brand_code] = b.brand_desc; });
    customBrands.forEach(b => { if (b.brand_code) brandNameMap[b.brand_code] = b.brand_name; });

    const findImage = (productName, code, basepack) => {
        if (!productName) return null;
        const name = productName.toUpperCase().trim();
        for (const img of productImages) {
            if (basepack && img.basepack_code && String(img.basepack_code).trim() === String(basepack).trim()) return img.image_url;
            if (img.basepack_code && code && String(img.basepack_code).trim() === String(code).trim()) return img.image_url;
            if (!img.itemvarient_desc) continue;
            const desc = img.itemvarient_desc.toUpperCase().trim();
            const matchLen = Math.min(12, name.length, desc.length);
            if (matchLen >= 8 && name.substring(0, matchLen) === desc.substring(0, matchLen)) return img.image_url;
        }
        return null;
    };

    return jsonData.map(p => {
        const meta = metaMap[p.CODE] || {};
        const img = meta.image_url || findImage(p.PRODUCT, p.CODE, p.IT_DESC2);
        const brand_code = meta.brand_code || productBrandMap[p.IT_DESC2 ? String(p.IT_DESC2).trim() : ''] || '';
        // This is the field buildFeedItems() (Facebook feed) actually reads —
        // previously never set, so every product fell back to 'Ekta Enterprises'.
        const brand_name = brand_code ? (brandNameMap[brand_code] || '') : '';
        return { ...p, image_url: img, brand_code, brand_name };
    });
}

// ── Products Route ────────────────────────────────────────────────────────────

/**
 * GET /api/app/products
 * Query params: page, limit, q (search)
 * Returns paginated in-stock product list.
 */
router.get('/products', async (req, res) => {
    try {
        const { jsonData: cachedProducts, productBrandMap } = await getEnrichedProducts();
        let jsonData = [...cachedProducts]; // shallow copy so we don't mutate cache

        if (req.query.codes) {
            const codes = req.query.codes.split(',').map(c => c.trim()).filter(Boolean);

            // For reorder lookups, we need product rate info regardless of current stock.
            // The cached enriched products only contain in-stock items, so we read PMPL directly.
            let pmplAll = [];
            try {
                pmplAll = await readDbf('PMPL');
            } catch (e) {
                // fallback to cached in-stock products
                pmplAll = cachedProducts;
            }

            const codesSet = new Set(codes);
            jsonData = pmplAll.filter(p => codesSet.has(p.CODE));

            req.query.q = '';
            req.query.brand = '';
            req.query.limit = '1000';
            req.query.sort = '';
        }

        // ── Fuzzy search helpers (pure JS, no extra deps) ──────────────────────

        /**
         * Levenshtein edit distance between two strings.
         * Returns integer number of single-char edits needed.
         */
        const levenshtein = (a, b) => {
            if (a === b) return 0;
            if (a.length === 0) return b.length;
            if (b.length === 0) return a.length;
            const dp = Array.from({ length: a.length + 1 }, (_, i) =>
                Array.from({ length: b.length + 1 }, (_, j) => (i === 0 ? j : j === 0 ? i : 0))
            );
            for (let i = 1; i <= a.length; i++) {
                for (let j = 1; j <= b.length; j++) {
                    dp[i][j] = a[i - 1] === b[j - 1]
                        ? dp[i - 1][j - 1]
                        : 1 + Math.min(dp[i - 1][j], dp[i][j - 1], dp[i - 1][j - 1]);
                }
            }
            return dp[a.length][b.length];
        };

        /**
         * Returns a similarity score 0–1 (1 = identical).
         * Uses Levenshtein normalised by max length.
         */
        const strSimilarity = (a, b) => {
            const maxLen = Math.max(a.length, b.length);
            if (maxLen === 0) return 1;
            return 1 - levenshtein(a, b) / maxLen;
        };

        /**
         * Best fuzzy score of `needle` against any word-token in `haystack`.
         * haystack is a lowercase product name string.
         */
        const bestTokenSimilarity = (needle, haystack) => {
            if (!needle || !haystack) return 0;
            // Check if needle is a prefix/substring of any token
            const tokens = haystack.split(/[\s\-\/]+/).filter(Boolean);
            let best = 0;
            for (const tok of tokens) {
                if (tok.startsWith(needle) || tok.includes(needle)) return 1; // exact hit
                const sim = strSimilarity(needle, tok.substring(0, needle.length + 2));
                if (sim > best) best = sim;
            }
            return best;
        };

        // ── Search filter ───────────────────────────────────────────────────────
        const query = req.query.q;
        let isFuzzyResult = false;
        if (query) {
            let queryWords = query.toLowerCase().split(/\s+/).filter(w => w.length > 0);

            // Smart translation dictionary for FMCG
            const hindiDict = {
                'साबुन': ['soap', 'bar', 'bathing'],
                'तेल': ['oil', 'hair'],
                'सर्फ': ['surf', 'detergent', 'powder', 'washing', 'excel'],
                'शैम्पू': ['shampoo', 'sachet'],
                'क्रीम': ['cream'],
                'चाय': ['tea', 'chai', 'dust', 'leaf'],
                'चायपत्ती': ['tea', 'chai', 'dust', 'leaf'],
                'बिस्किट': ['biscuit', 'marie', 'parle'],
                'नमकीन': ['namkeen', 'bhujia', 'mixture'],
                'लीटर': ['ltr', 'litre', 'l'],
                'किलो': ['kg', 'kilo'],
                'ग्राम': ['g', 'gm', 'gram'],
                'एमएल': ['ml'],
                'महाकोष': ['mk', 'mahakosh'],
                'महाकोश': ['mk', 'mahakosh'],
                'नंबर': ['no', 'number'],
                'वन': ['1', 'one'],
                'वाला': [], 'का': [], 'की': [], 'और': [], 'पैक': ['pack', 'pkt']
            };

            const expandedWords = [];
            const numbers = [];

            for (const word of queryWords) {
                // If it's a number, save it for MRP/Rate matching
                if (!isNaN(parseFloat(word))) {
                    numbers.push(parseFloat(word));
                    expandedWords.push(word);
                    continue;
                }

                if (hindiDict[word]) {
                    expandedWords.push(...hindiDict[word]);
                } else {
                    // Transliterate and simplify (riin -> rin, mhaakosh -> mahakosh)
                    let trans = transliterate(word).toLowerCase();
                    trans = trans.replace(/aa/g, 'a').replace(/ii/g, 'i').replace(/uu/g, 'u').replace(/ee/g, 'i').replace(/oo/g, 'u');
                    if (trans.startsWith('mh')) trans = trans.replace('mh', 'mah');
                    if (trans.startsWith('lh')) trans = trans.replace('lh', 'lah');
                    expandedWords.push(trans);

                    // Add the original word just in case
                    expandedWords.push(word);
                }
            }

            const scoredData = jsonData.map(p => {
                let score = 0;
                const prodLower = (p.PRODUCT || '').toLowerCase();
                const codeLower = (p.CODE || '').toLowerCase();

                // Exact matches get a huge boost
                const fullQuery = query.toLowerCase();
                if (prodLower === fullQuery || codeLower === fullQuery) score += 1000;
                else if (prodLower.includes(fullQuery) || codeLower.includes(fullQuery)) score += 100;

                // Check individual words
                for (const word of expandedWords) {
                    if (word.length === 0) continue;
                    if (new RegExp(`\\b${word}\\b`).test(prodLower)) score += 10;
                    else if (prodLower.includes(word)) score += 1;

                    if (codeLower.includes(word)) score += 10;
                }

                // Smart Number Matching (if user says "10 wala")
                for (const num of numbers) {
                    const mrp = parseFloat(p.MRP1 || '0');
                    const rate = parseFloat(p.RATE1 || '0');
                    if (mrp === num || rate === num) {
                        score += 50; // High boost for matching price
                    } else if (prodLower.includes(num.toString())) {
                        score += 20; // Boost if number is in product name (e.g. 100G)
                    }
                }

                return { ...p, _searchScore: score };
            });

            // ── Primary filter: exact/substring/transliteration matches ─────────
            const exactMatches = scoredData
                .filter(p => p._searchScore > 0)
                .sort((a, b) => b._searchScore - a._searchScore);

            if (exactMatches.length > 0) {
                // We have good matches — use them
                jsonData = exactMatches;
            } else {
                // ── Fuzzy fallback: tolerate typos via Levenshtein ─────────────
                isFuzzyResult = true;

                // Only non-number query words participate in fuzzy matching
                const fuzzyWords = expandedWords.filter(w => w.length >= 3 && isNaN(parseFloat(w)));

                const fuzzyScored = jsonData.map(p => {
                    const prodLower = (p.PRODUCT || '').toLowerCase();
                    const codeLower = (p.CODE || '').toLowerCase();
                    let fuzzyScore = 0;

                    for (const word of fuzzyWords) {
                        // Best similarity of this word token vs product name tokens
                        const sim = bestTokenSimilarity(word, prodLower);
                        // Threshold: at least 0.6 similarity (tolerates ~40% edits)
                        if (sim >= 0.6) {
                            fuzzyScore += Math.round(sim * 50);
                        }
                        // Also fuzzy match against product CODE
                        const codeSim = strSimilarity(word, codeLower.substring(0, word.length + 2));
                        if (codeSim >= 0.7) {
                            fuzzyScore += Math.round(codeSim * 30);
                        }
                    }

                    // Number matching still applies
                    for (const num of numbers) {
                        const mrp = parseFloat(p.MRP1 || '0');
                        const rate = parseFloat(p.RATE1 || '0');
                        if (mrp === num || rate === num) fuzzyScore += 50;
                        else if (prodLower.includes(num.toString())) fuzzyScore += 20;
                    }

                    return { ...p, _searchScore: fuzzyScore, _fuzzy: fuzzyScore > 0 };
                });

                jsonData = fuzzyScored
                    .filter(p => p._searchScore > 0)
                    .sort((a, b) => b._searchScore - a._searchScore)
                    .slice(0, 40); // cap fuzzy results to top 40
            }
        }

        // Brand filter
        const brand = req.query.brand;
        if (brand) {
            // Custom brand assignments live in product_meta.brand_code and override
            // the basepack mapping (same rule as /brands product_count).
            const metaList = await appDb.getAllProductMeta().catch(() => []);
            const metaBrandMap = {};
            metaList.forEach(m => { if (m.brand_code) metaBrandMap[m.product_code] = m.brand_code; });
            jsonData = jsonData.filter(p => {
                const basepack = p.IT_DESC2 ? String(p.IT_DESC2).trim() : '';
                const brandCode = metaBrandMap[p.CODE] || productBrandMap[basepack] || '';
                return brandCode === brand;
            });
        }

        // Evaluate schemes before sorting and pagination
        const schemeRouter = require('../shikhar_scheme');
        const allSchemes = typeof schemeRouter.getActiveSchemesFromDBF === 'function' ? await schemeRouter.getActiveSchemesFromDBF().catch(() => ({})) : {};

        // SCHDTL holds separate retail (CUST_CAT R) and wholesale (W) ladders for the same item; summing both
        // doubles the discount. Show only the logged-in party's side, as billing does. No session = retail.
        let partySide = 'R';
        try {
            const auth = req.headers['authorization'] || '';
            const token = auth.startsWith('Bearer ') ? auth.slice(7) : null;
            const session = token ? await appDb.getSession(token) : null;
            if (session && schemeRouter.getPartySide) partySide = await schemeRouter.getPartySide(String(session.party_code));
        } catch (err) {
            console.error('[app/products] party side lookup failed, showing retail schemes', err.message);
        }
        const schemesMap = {};
        for (const [code, rows] of Object.entries(allSchemes)) {
            schemesMap[code] = rows.filter(sch => schemeRouter.schemeAppliesToSide(sch.custCat, partySide));
        }

        const d = new Date();
        const y = d.getFullYear();
        const m = String(d.getMonth() + 1).padStart(2, '0');
        const day = String(d.getDate()).padStart(2, '0');
        const todayNum = parseInt('' + y + m + day, 10);

        const getIntDate = (val) => {
            if (!val) return 0;
            if (typeof val === 'string' && val.length === 8) return parseInt(val, 10);
            const d2 = new Date(val);
            if (isNaN(d2.getTime())) return 0;
            const y2 = d2.getFullYear();
            const m2 = String(d2.getMonth() + 1).padStart(2, '0');
            const day2 = String(d2.getDate()).padStart(2, '0');
            return parseInt('' + y2 + m2 + day2, 10);
        };

        // Attach boolean _hasScheme for sorting
        jsonData.forEach(p => {
            let hasScheme = false;
            if (schemesMap[p.CODE]) {
                hasScheme = schemesMap[p.CODE].some(sch => {
                    const fromDateNum = getIntDate(sch.schFrom);
                    const toDateNum = getIntDate(sch.schTo);
                    return todayNum >= fromDateNum && todayNum <= toDateNum;
                });
            }
            p._hasScheme = hasScheme;
        });

        // Apply sorting based on req.query.sort (only if search score wasn't applied or user explicitly sorted)
        const sort = req.query.sort;
        if (sort === 'az') {
            jsonData.sort((a, b) => (a.PRODUCT || '').localeCompare(b.PRODUCT || ''));
        } else if (sort === 'mrp') {
            jsonData.sort((a, b) => {
                const diff = (parseFloat(a.MRP1) || 0) - (parseFloat(b.MRP1) || 0);
                return diff !== 0 ? diff : (a.PRODUCT || '').localeCompare(b.PRODUCT || '');
            });
        } else if (sort === 'mrp-desc') {
            jsonData.sort((a, b) => {
                const diff = (parseFloat(b.MRP1) || 0) - (parseFloat(a.MRP1) || 0);
                return diff !== 0 ? diff : (a.PRODUCT || '').localeCompare(b.PRODUCT || '');
            });
        } else if (sort === 'scheme') {
            jsonData.sort((a, b) => {
                if (a._hasScheme && !b._hasScheme) return -1;
                if (!a._hasScheme && b._hasScheme) return 1;
                return (a.PRODUCT || '').localeCompare(b.PRODUCT || '');
            });
        } else {
            // Default sort: float products from the user's last 5 purchases to the top
            try {
                const auth = req.headers['authorization'] || '';
                const token = auth.startsWith('Bearer ') ? auth.slice(7) : null;
                if (token) {
                    const session = await appDb.getSession(token);
                    if (session) {
                        const partyCode = String(session.party_code).trim().toUpperCase();

                        // Read billdtl.json to get recent purchase product codes
                        const [billdtl, bills] = await Promise.all([
                            readDbf('BILLDTL', { fields: ['SERIES', 'BILL', 'CODE', 'IT_CODE'] }).catch(() => []),
                            readDbf('BILL', { where: { C_CODE: (v) => String(v || '').trim().toUpperCase() === partyCode } }).catch(() => []),
                        ]);

                        // Get the last 5 bills for this party, sorted newest first
                        const userBills = bills
                            .filter(b => b && String(b.C_CODE || '').trim().toUpperCase() === partyCode)
                            .sort((a, b) => {
                                const da = new Date(a.DATE || a.DT_BILL || 0);
                                const db2 = new Date(b.DATE || b.DT_BILL || 0);
                                return db2 - da;
                            })
                            .slice(0, 5);

                        if (userBills.length > 0) {
                            // Build a set of bill keys (series+bill) for the last 5
                            const recentBillKeys = new Set(
                                userBills.map(b => `${String(b.SERIES || '').trim().toUpperCase()}|${String(b.BILL || b.BILL_NO || '').trim()}`)
                            );

                            // Collect product codes from those bills in order (newest bill first)
                            const recentCodes = [];
                            const seenCodes = new Set();
                            for (const bill of userBills) {
                                const billKey = `${String(bill.SERIES || '').trim().toUpperCase()}|${String(bill.BILL || bill.BILL_NO || '').trim()}`;
                                const lineItems = billdtl.filter(d => {
                                    const dKey = `${String(d.SERIES || '').trim().toUpperCase()}|${String(d.BILL || '').trim()}`;
                                    return dKey === billKey;
                                });
                                for (const item of lineItems) {
                                    const code = String(item.CODE || item.IT_CODE || '').trim().toUpperCase();
                                    if (code && !seenCodes.has(code)) {
                                        seenCodes.add(code);
                                        recentCodes.push(code);
                                    }
                                }
                            }

                            if (recentCodes.length > 0) {
                                // Build a rank map (lower index = higher priority)
                                const rankMap = {};
                                recentCodes.forEach((code, idx) => { rankMap[code] = idx; });

                                jsonData.sort((a, b) => {
                                    const ra = rankMap[String(a.CODE || '').trim().toUpperCase()];
                                    const rb = rankMap[String(b.CODE || '').trim().toUpperCase()];
                                    const aIsRecent = ra !== undefined;
                                    const bIsRecent = rb !== undefined;
                                    if (aIsRecent && !bIsRecent) return -1;
                                    if (!aIsRecent && bIsRecent) return 1;
                                    if (aIsRecent && bIsRecent) return ra - rb;
                                    return 0; // keep original order for non-recent
                                });
                            }
                        }
                    }
                }
            } catch (e) {
                // Non-critical — silently ignore, keep default order
                console.error('[app/products] Default sort (past purchases) failed:', e.message);
            }
        }

        // Pagination
        const page = parseInt(req.query.page) || 1;
        const limit = parseInt(req.query.limit) || 20;
        const startIndex = (page - 1) * limit;

        // Image + meta enrichment via shared helper (same logic as getProductsWithImages)
        const [productImages, productMeta] = await Promise.all([
            appDb.getAllProductImages().catch(() => []),
            appDb.getAllProductMeta().catch(() => []),
        ]);

        const metaMap = {};
        productMeta.forEach(m => { metaMap[m.product_code] = m; });

        const findImage = (productName, code, basepack) => {
            if (!productName) return null;
            const name = productName.toUpperCase().trim();
            for (const img of productImages) {
                if (basepack && img.basepack_code && String(img.basepack_code).trim() === String(basepack).trim()) {
                    return img.image_url;
                }
                if (img.basepack_code && code && String(img.basepack_code).trim() === String(code).trim()) {
                    return img.image_url;
                }
                if (!img.itemvarient_desc) continue;
                const desc = img.itemvarient_desc.toUpperCase().trim();
                const matchLen = Math.min(12, name.length, desc.length);
                if (matchLen >= 8 && name.substring(0, matchLen) === desc.substring(0, matchLen)) {
                    return img.image_url;
                }
            }
            return null;
        };

        const results = jsonData.slice(startIndex, startIndex + limit).map(p => {
            let productSchemes = [];
            if (schemesMap[p.CODE]) {
                productSchemes = schemesMap[p.CODE].filter(sch => {
                    const fromDateNum = getIntDate(sch.schFrom);
                    const toDateNum = getIntDate(sch.schTo);
                    return todayNum >= fromDateNum && todayNum <= toDateNum;
                }).map(sch => ({
                    slab1: sch.slab1,
                    slab2: sch.slab2,
                    discount: sch.discount
                }));
            }

            const meta = metaMap[p.CODE] || {};
            const img = meta.image_url || findImage(p.PRODUCT, p.CODE, p.IT_DESC2);

            return {
                CODE: p.CODE,
                PRODUCT: meta.nickname || p.PRODUCT, // override product name with nickname if present
                UNIT_1: p.UNIT_1,
                UNIT_2: p.UNIT_2,
                MULT_F: p.MULT_F,
                RATE1: p.RATE1,
                MRP1: p.MRP1,
                PACK: p.PACK,
                stock: p.stock,
                image_url: img,
                schemes: productSchemes,
                brand_code: meta.brand_code || productBrandMap[p.IT_DESC2 ? String(p.IT_DESC2).trim() : ''] || ''
            };
        });

        res.json({ data: results, total: jsonData.length, page, limit, isFuzzy: isFuzzyResult });
    } catch (error) {
        console.error('[app/products]', error);
        res.status(500).json({ error: 'Failed to fetch products' });
    }
});

// ── Orders Routes ─────────────────────────────────────────────────────────────

const ordersPath = path.join(__dirname, '../../db/app/orders.json');

const readOrders = async () => {
    await ensureDirectoryExistence(ordersPath);
    try {
        const data = await fs.readFile(ordersPath, 'utf8');
        return JSON.parse(data);
    } catch (e) {
        if (e.code === 'ENOENT') return [];
        throw e;
    }
};

const writeOrders = async (orders) => {
    const ordersJson = JSON.stringify(orders, null, 2);
    const promises = [fs.writeFile(ordersPath, ordersJson)];

    if (process.env.DBF_FOLDER_PATH) {
        const mirrorPath = path.join(process.env.DBF_FOLDER_PATH, 'orders', 'orders.json');
        try {
            await ensureDirectoryExistence(mirrorPath);
            promises.push(fs.writeFile(mirrorPath, ordersJson));
        } catch (e) {
            console.error('Failed to write mirrored orders.json:', e);
        }
    }

    return Promise.all(promises);
};

// ── Bidirectional mirror watcher ───────────────────────────────────────────────
// When dbf_folder_path/orders/orders.json is changed externally (e.g. by another
// process / desktop app), copy it back into server/db/app/orders.json so the
// server always serves the latest data.
// A "syncing" flag prevents the watcher from echo-looping when writeOrders itself
// writes to the mirror file.

let _mirrorSyncInProgress = false;

const startMirrorWatcher = () => {
    if (!process.env.DBF_FOLDER_PATH) return;

    const mirrorPath = path.join(process.env.DBF_FOLDER_PATH, 'orders', 'orders.json');

    // Use a debounce so rapid successive writes only trigger one sync
    let debounceTimer = null;

    const syncFromMirror = async () => {
        if (_mirrorSyncInProgress) return; // skip – we wrote this ourselves
        try {
            const raw = await fs.readFile(mirrorPath, 'utf8');
            JSON.parse(raw); // validate JSON before overwriting
            _mirrorSyncInProgress = true;
            await fs.writeFile(ordersPath, raw);
            console.log('[orders] Mirror → primary sync complete');
        } catch (e) {
            // File may be mid-write or not valid JSON yet; ignore silently
        } finally {
            _mirrorSyncInProgress = false;
        }
    };

    // Ensure the directory exists before trying to watch
    ensureDirectoryExistence(mirrorPath).then(() => {
        // Create the file if it doesn't exist so fs.watch has a target
        fs.access(mirrorPath).catch(() => fs.writeFile(mirrorPath, '[]'));

        const fsSync = require('fs');
        fsSync.watch(mirrorPath, (eventType) => {
            if (eventType !== 'change') return;
            clearTimeout(debounceTimer);
            debounceTimer = setTimeout(syncFromMirror, 300);
        });

        console.log(`[orders] Watching mirror file: ${mirrorPath}`);
    }).catch(e => {
        console.warn('[orders] Could not start mirror watcher:', e.message);
    });
};

// Also patch writeOrders to set the flag so the watcher ignores our own writes
const _origWriteOrders = writeOrders;
const writeOrdersWithFlag = async (orders) => {
    _mirrorSyncInProgress = true;
    try {
        await _origWriteOrders(orders);
    } finally {
        // Clear flag after a short delay (enough for the watcher event to fire)
        setTimeout(() => { _mirrorSyncInProgress = false; }, 500);
    }
};

// Replace writeOrders references below with the flagged version
// (we reassign the const via a wrapper — routes below call writeOrders by closure)
// Start the watcher when this module loads
startMirrorWatcher();

/**
 * GET /api/app/orders
 * Headers: Authorization: Bearer <token>
 * Returns orders for the authenticated party.
 */
router.get('/orders', requireAppAuth, async (req, res) => {
    try {
        const orders = await readOrders();
        const userOrders = orders
            .filter(o => o.partyCode === req.appPartyCode)
            .sort((a, b) => new Date(b.date) - new Date(a.date));

        // Orders invoiced before invoiceAmount was stored: look the billed amount up (read-only)
        const missing = userOrders.filter(o => o.status === 'Invoiced' && o.invoiceBillNo && o.invoiceAmount == null);
        if (missing.length > 0) {
            const lookup = await loadBilledAmounts();
            for (const o of missing) {
                const amt = lookup(o.invoiceSeries, o.invoiceBillNo);
                if (amt != null) o.invoiceAmount = amt;
            }
        }
        res.json(userOrders);
    } catch (err) {
        console.error('[app/orders GET]', err);
        res.status(500).json({ error: 'Failed to fetch orders' });
    }
});

/**
 * GET /api/app/past-invoices
 * Headers: Authorization: Bearer <token>
 * Returns past invoices (from DBF) for the authenticated party.
 */
router.get('/past-invoices', requireAppAuth, async (req, res) => {
    try {
        const DBF_FOLDER_PATH = process.env.DBF_FOLDER_PATH;
        if (!DBF_FOLDER_PATH) {
            return res.status(500).json({ error: 'DBF_FOLDER_PATH not configured on server' });
        }

        // Load bill.json (invoice headers)
        let bills = [];
        try {
            const wantCode = String(req.appPartyCode).trim().toUpperCase();
            bills = await readDbf('BILL', { where: { C_CODE: (v) => String(v || '').trim().toUpperCase() === wantCode } });
        } catch (e) {
            console.error('[app/past-invoices] Error reading bill.json:', e.message);
            // Fallback or empty if not found
        }

        // Filter bills by the user's party code
        const userCode = String(req.appPartyCode).trim().toUpperCase();
        let userInvoices = bills.filter(b => b && String(b.C_CODE || '').trim().toUpperCase() === userCode);

        // Sort by date (newest first)
        userInvoices.sort((a, b) => {
            const dateA = new Date(a.DATE || a.date || a.DT_BILL);
            const dateB = new Date(b.DATE || b.date || b.DT_BILL);
            return dateB.getTime() - dateA.getTime();
        });

        // Limit to recent ones if needed, or send all. Let's send the last 100 max.
        res.json(userInvoices.slice(0, 100));
    } catch (err) {
        console.error('[app/past-invoices GET]', err);
        res.status(500).json({ error: 'Failed to fetch past invoices' });
    }
});

/**
 * POST /api/app/orders
 * Headers: Authorization: Bearer <token>
 * Body: { items: [...], totalAmount, notes?, paymentMode? }
 * partyCode is taken from the session — not trusted from client.
 */
router.post('/orders', requireAppAuth, async (req, res) => {
    const { items, totalAmount, notes, paymentMode } = req.body;
    if (!items || !Array.isArray(items) || items.length === 0) {
        return res.status(400).json({ error: 'items array is required' });
    }

    try {
        const orders = await readOrders();
        const party = req.appParty;

        // Calculate Custom Schemes Discount
        let customDiscount = 0;
        try {
            const schemes = await appDb.getAllSchemes();
            const activeSchemes = schemes.filter(s => s.is_active === 1);
            const now = new Date();

            for (const scheme of activeSchemes) {
                if (scheme.start_date && new Date(scheme.start_date) > now) continue;
                if (scheme.end_date && new Date(scheme.end_date) < now) continue;

                if (scheme.scheme_type === 'first_purchase') {
                    const userOrders = orders.filter(o => o.partyCode === req.appPartyCode);
                    if (userOrders.length === 0) {
                        customDiscount += scheme.discount_amount;
                    }
                } else if (scheme.scheme_type === 'overall_bill_amount') {
                    if (totalAmount >= (scheme.condition_qty || 0)) {
                        customDiscount += scheme.discount_amount;
                    }
                } else if (scheme.scheme_type === 'item_quantity') {
                    const targetItem = items.find(i => String(i.productCode).trim().toUpperCase() === String(scheme.condition_code).trim().toUpperCase());
                    if (targetItem && (targetItem.qtyBoxes >= (scheme.condition_qty || 0) || (targetItem.qtyPcs + (targetItem.qtyBoxes * 10)) >= (scheme.condition_qty || 0))) {
                        // Just checking if they have at least that many boxes (or equivalent if just qty)
                        customDiscount += scheme.discount_amount;
                    }
                }
            }
        } catch (err) {
            console.error('[app/orders POST] error calculating schemes', err);
        }

        // Calculate the next T series bill number to assign a unique ID
        let maxTBill = 0;

        const checkMax = (data, getSeries, getBillNo) => {
            if (!Array.isArray(data)) return;
            data.forEach(entry => {
                const s = getSeries(entry)?.toUpperCase();
                const b = Number(getBillNo(entry));
                if (s === 'T' && !isNaN(b)) {
                    if (b > maxTBill) maxTBill = b;
                }
            });
        };

        try {
            const invData = await fs.readFile(path.join(__dirname, '../../db/invoicing.json'), 'utf8').then(JSON.parse);
            checkMax(invData, e => e.series, e => e.billNo);
        } catch (e) { }

        try {
            const appInvData = await fs.readFile(path.join(__dirname, '../../db/approved/invoicing.json'), 'utf8').then(JSON.parse);
            checkMax(appInvData, e => e.series, e => e.billNo);
        } catch (e) { }

        try {
            const billdtlData = await readDbf('BILLDTL', { fields: ['SERIES', 'BILL'] });
            checkMax(billdtlData, e => e.SERIES, e => e.BILL);
        } catch (e) { }

        checkMax(orders, e => e.series, e => e.billNo);

        const nextTBillNo = maxTBill + 1;

        const newOrder = {
            id: `T${nextTBillNo}`,
            series: 'T',
            billNo: nextTBillNo,
            date: new Date().toISOString(),
            status: 'Pending',
            partyCode: req.appPartyCode,
            partyName: party?.C_NAME || req.appPartyCode,
            items,
            totalAmount: totalAmount || 0,
            customDiscount: customDiscount,
            notes: notes || '',
            paymentMode: paymentMode || 'Cash',
        };

        orders.push(newOrder);
        await writeOrdersWithFlag(orders);

        res.json({ success: true, order: newOrder });
    } catch (err) {
        console.error('[app/orders POST]', err);
        res.status(500).json({ error: 'Failed to place order' });
    }
});

/**
 * PATCH /api/app/orders/:id
 * Headers: Authorization: Bearer <token>
 * Body: { items: [...], totalAmount }
 * Allows the owner of a PENDING (not yet Approved / Invoiced) order to update it.
 * Items can be removed (by omitting them), qty changed, or new items added.
 */
router.patch('/orders/:id', requireAppAuth, async (req, res) => {
    const { id } = req.params;
    const { items, totalAmount, paymentMode, notes } = req.body;

    if (!items || !Array.isArray(items)) {
        return res.status(400).json({ error: 'items array is required' });
    }

    try {
        const orders = await readOrders();
        const idx = orders.findIndex(o => o.id === id);

        if (idx === -1) return res.status(404).json({ error: 'Order not found' });

        const order = orders[idx];

        // Ownership check
        if (order.partyCode !== req.appPartyCode) {
            return res.status(403).json({ error: 'You can only edit your own orders' });
        }

        // Status check – only Pending orders can be edited
        if (order.status !== 'Pending') {
            return res.status(400).json({ error: `Order cannot be edited — current status is "${order.status}"` });
        }

        // If items array is empty, cancel the whole order
        if (items.length === 0) {
            orders[idx].status = 'Rejected';
            orders[idx].adminNote = 'Cancelled by customer';
            orders[idx].updatedAt = new Date().toISOString();
            await writeOrdersWithFlag(orders);
            return res.json({ success: true, order: orders[idx], cancelled: true });
        }

        orders[idx].items = items;
        orders[idx].totalAmount = totalAmount || 0;
        if (paymentMode !== undefined) orders[idx].paymentMode = paymentMode;
        if (notes !== undefined) orders[idx].notes = notes;
        orders[idx].updatedAt = new Date().toISOString();
        orders[idx].customerEdited = true;

        await writeOrdersWithFlag(orders);
        res.json({ success: true, order: orders[idx] });
    } catch (err) {
        console.error('[app/orders PATCH]', err);
        res.status(500).json({ error: 'Failed to update order' });
    }
});

// ── Admin-facing Routes ───────────────────────────────────────────────────────
// The global CMS middleware does not cover /api/app, so every /admin route here
// must name its own guard (requireAppAdmin / requireAdminJwtAuth).
// They are prefixed with /admin/ and called by the CMS frontend.

/**
 * GET /api/app/admin/orders
 * Returns all app orders (admin only).
 * Query: status (optional filter: Pending|Approved|Rejected)
 */
router.get('/admin/orders', requireAdminJwtAuth, async (req, res) => {
    try {
        const orders = await readOrders();
        const { status } = req.query;
        const filtered = status
            ? orders.filter(o => o.status === status)
            : orders;
        // Sort newest first
        filtered.sort((a, b) => new Date(b.date) - new Date(a.date));
        res.json(filtered);
    } catch (err) {
        console.error('[app/admin/orders]', err);
        res.status(500).json({ error: 'Failed to fetch orders' });
    }
});

/**
 * Push the customer-app shop when its order moves forward (live tracker in the app).
 * Fire-and-forget: a failed push never blocks the admin action.
 */
const ORDER_PUSH_TEXT = {
    Approved: o => ({ title: `✅ Order #${String(o.id).slice(-6)} confirmed`, message: 'Ekta Enterprises has confirmed your order. Your bill is being prepared.' }),
    Invoiced: o => ({
        title: `🧾 Order #${String(o.id).slice(-6)} billed`,
        message: o.invoiceRef ? `Invoice ${o.invoiceRef} is ready. Tap to view.` : 'Your bill is ready. Tap to view.',
    }),
    Rejected: o => ({ title: `Order #${String(o.id).slice(-6)} cancelled`, message: o.adminNote || 'Please contact Ekta Enterprises for details.' }),
};
const notifyOrderStatus = (order, prevStatus) => {
    const text = ORDER_PUSH_TEXT[order.status];
    if (!text || order.status === prevStatus || !order.partyCode) return;
    // Profile > Notifications > "Order updates" switched off: stay quiet
    appDb.getPrefs(order.partyCode).catch(() => ({})).then(prefs => {
        if (prefs.orderUpdates === false) return;
        try {
            const { sendNotificationToParty } = require('../push');
            sendNotificationToParty(order.partyCode, {
                ...text(order),
                data: { url: `/order/${order.id}`, type: 'order-status', orderId: String(order.id), status: order.status },
            }).catch(err => console.error('[app/orders] push failed:', err.message));
        } catch (err) {
            console.error('[app/orders] push unavailable:', err.message);
        }
    });
};

/**
 * PATCH /api/app/admin/orders/:id/status
 * Body: { status: 'Approved' | 'Rejected', note?: string }
 */
router.patch('/admin/orders/:id/status', requireAdminJwtAuth, async (req, res) => {
    const { id } = req.params;
    const { status, note } = req.body;

    const validStatuses = ['Approved', 'Rejected', 'Pending', 'Invoiced'];
    if (!validStatuses.includes(status)) {
        return res.status(400).json({ error: `status must be one of: ${validStatuses.join(', ')}` });
    }

    try {
        const orders = await readOrders();
        const idx = orders.findIndex(o => o.id === id);
        if (idx === -1) return res.status(404).json({ error: 'Order not found' });

        const prevStatus = orders[idx].status;
        orders[idx].status = status;
        orders[idx].adminNote = note || '';
        orders[idx].updatedAt = new Date().toISOString();

        await writeOrdersWithFlag(orders);
        notifyOrderStatus(orders[idx], prevStatus);
        res.json({ success: true, order: orders[idx] });
    } catch (err) {
        console.error('[app/admin/orders PATCH]', err);
        res.status(500).json({ error: 'Failed to update order' });
    }
});

/**
 * Billed amount (rounded to the rupee, as printed) per series + bill no. Web invoices live in
 * server/db/invoicing.json until synced to the DBF; synced bills are in bill.json, where
 * N_B_AMT can be 0 and ORG_AMT holds the amount.
 */
async function loadBilledAmounts() {
    const amounts = new Map();
    const key = (series, bill) => `${String(series || '').trim().toUpperCase()}-${parseInt(bill, 10)}`;
    try {
        for (const b of await readDbf('BILL', { fields: ['SERIES', 'BILL', 'N_B_AMT', 'ORG_AMT'] })) {
            const amt = Number(b && (b.N_B_AMT || b.ORG_AMT));
            if (b && amt > 0) amounts.set(key(b.SERIES, b.BILL), Math.round(amt));
        }
    } catch { /* not converted yet */ }
    try {
        const raw = await fs.readFile(path.join(__dirname, '..', '..', 'db', 'invoicing.json'), 'utf8');
        for (const inv of JSON.parse(raw)) {
            const amt = Number(inv && inv.total);
            if (inv && amt > 0) amounts.set(key(inv.series, inv.billNo), Math.round(amt));
        }
    } catch { /* none pending */ }
    return (series, bill) => (amounts.has(key(series, bill)) ? amounts.get(key(series, bill)) : null);
}

/**
 * PATCH /api/app/admin/orders/:id/mark-invoiced
 * Body: { billNo: string, series: string }
 * Marks an app order as Invoiced and stores the bill reference.
 */
router.patch('/admin/orders/:id/mark-invoiced', requireAppAdmin('App Orders', 'Invoicing'), async (req, res) => {
    const { id } = req.params;
    const { billNo, series, invoiceAmount } = req.body;

    if (!billNo || !series) {
        return res.status(400).json({ error: 'billNo and series are required' });
    }

    try {
        const orders = await readOrders();
        const idx = orders.findIndex(o => o.id === id);
        if (idx === -1) return res.status(404).json({ error: 'Order not found' });

        const prevStatus = orders[idx].status;
        orders[idx].status = 'Invoiced';
        orders[idx].invoiceBillNo = billNo;
        orders[idx].invoiceSeries = series;
        orders[idx].invoiceRef = `${series}-${billNo}`;
        // What the customer was actually billed (qty can be cut to stock, schemes recalculated)
        const amount = Number(invoiceAmount);
        const billed = Number.isFinite(amount) && amount > 0
            ? Math.round(amount)
            : (await loadBilledAmounts())(series, billNo);
        if (billed != null) orders[idx].invoiceAmount = billed;
        orders[idx].updatedAt = new Date().toISOString();

        await writeOrdersWithFlag(orders);
        notifyOrderStatus(orders[idx], prevStatus);
        res.json({ success: true, order: orders[idx] });
    } catch (err) {
        console.error('[app/admin/orders/mark-invoiced PATCH]', err);
        res.status(500).json({ error: 'Failed to mark order as invoiced' });
    }
});

/**
 * GET /api/app/admin/stats
 * Returns count of pending/approved/rejected orders.
 */
router.get('/admin/stats', requireAdminJwtAuth, async (req, res) => {
    try {
        const orders = await readOrders();
        const stats = {
            total: orders.length,
            pending: orders.filter(o => o.status === 'Pending').length,
            approved: orders.filter(o => o.status === 'Approved').length,
            rejected: orders.filter(o => o.status === 'Rejected').length,
            invoiced: orders.filter(o => o.status === 'Invoiced').length,
        };
        res.json(stats);
    } catch (err) {
        console.error('[app/admin/stats]', err);
        res.status(500).json({ error: 'Failed to fetch stats' });
    }
});

/**
 * POST /api/app/admin/product-image
 * Headers: Authorization: Bearer <token>
 * Body: { productCode, imageUrl }
 */
router.post('/admin/product-image', requireAdminJwtAuth, async (req, res) => {
    const { productCode, imageUrl } = req.body;
    if (!productCode || !imageUrl) return res.status(400).json({ error: 'productCode and imageUrl required' });

    let finalUrl = imageUrl;
    if (imageUrl.startsWith('data:image')) {
        const matches = imageUrl.match(/^data:image\/([A-Za-z-+\/]+);base64,(.+)$/);
        if (matches && matches.length === 3) {
            const ext = matches[1] === 'jpeg' ? 'jpg' : matches[1];
            const data = Buffer.from(matches[2], 'base64');
            const filename = `prod_${productCode.replace(/[^a-zA-Z0-9]/g, '')}_${Date.now()}.${ext}`;
            // Same folder express.static serves (server/public), like push.js / promotions.js
            const uploadDir = path.join(__dirname, '../../public/uploads');
            await ensureDirectoryExistence(path.join(uploadDir, filename));
            await fs.writeFile(path.join(uploadDir, filename), data);
            finalUrl = `/uploads/${filename}`;
        }
    }

    try {
        await appDb.updateProductMetaImage(productCode, finalUrl);
        invalidateImageMap();
        res.json({ success: true, imageUrl: finalUrl });
    } catch (err) {
        console.error('[app/admin/product-image POST]', err);
        res.status(500).json({ error: 'Failed to update image' });
    }
});

/**
 * Product image search for the admin listing tools.
 * GET /api/app/admin/image-search?q=search_term&source=amazon|google|blinkit
 * GET /api/app/admin/amazon-search?q=search_term   (legacy alias, source=amazon)
 *
 * amazon  - scrapes amazon.in search; if Amazon answers with its bot check,
 *           falls back to Google image search limited to amazon.in.
 * google  - Google image search (via Serper.dev).
 * blinkit - Blinkit blocks server requests, so this is Google image search
 *           limited to blinkit.com.
 * Google needs SERPER_API_KEY in the server .env.
 */
class ImageSearchError extends Error {
    constructor(message, status = 502, extra = {}) {
        super(message);
        this.status = status;
        this.extra = extra;
    }
}

const googleImageSearchConfigured = () => !!process.env.SERPER_API_KEY;

// Google Images results via Serper.dev (Google's own Custom Search JSON API is
// closed to new customers). `site` limits results to one domain.
async function searchGoogleImages(q, site) {
    if (!googleImageSearchConfigured()) {
        throw new ImageSearchError('Google image search is not set up: add SERPER_API_KEY to the server .env', 503, { notConfigured: true });
    }
    const response = await axios.post('https://google.serper.dev/images', {
        q: site ? `${q} site:${site}` : q,
        gl: 'in',
        num: 10,
    }, {
        headers: { 'X-API-KEY': process.env.SERPER_API_KEY, 'Content-Type': 'application/json' },
        timeout: 15000,
        validateStatus: () => true,
    });
    if (response.status !== 200) {
        const reason = response.data && response.data.message;
        throw new ImageSearchError(`Google image search failed (${response.status})${reason ? ': ' + reason : ''}`);
    }
    let items = (response.data && response.data.images) || [];
    if (site) {
        // The site: operator is not always honoured; keep on-site results when there are any
        const onSite = items.filter(it => {
            const host = String(it.domain || '').toLowerCase();
            return host === site || host.endsWith('.' + site);
        });
        if (onSite.length > 0) items = onSite;
    }
    return [...new Set(items.map(it => it.imageUrl).filter(l => typeof l === 'string' && /^https:\/\//.test(l)))];
}

async function scrapeAmazonImages(q) {
    const amazonUrl = `https://www.amazon.in/s?k=${encodeURIComponent(q)}`;
    const response = await axios.get(amazonUrl, {
        headers: {
            'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/91.0.4472.124 Safari/537.36',
            'Accept': 'text/html,application/xhtml+xml,application/xml;q=0.9,image/webp,*/*;q=0.8',
            'Accept-Language': 'en-US,en;q=0.5',
        },
        timeout: 15000,
        validateStatus: () => true,
    });
    // Amazon serves a bot-check interstitial (no results) instead of the search page
    const html = String(response.data || '');
    const blocked = response.status !== 200
        || (/bm-verify|_sec\/verify|api-services-support@amazon|captcha/i.test(html) && !html.includes('s-image'));
    if (blocked) {
        throw new ImageSearchError('Amazon is blocking automated searches from this server', 502, { blocked: true });
    }
    const $ = cheerio.load(html);
    const images = [];
    $('.s-image').each((i, el) => {
        const src = $(el).attr('src');
        if (src && src.startsWith('https://m.media-amazon.com/images/I/')) {
            // remove resize parameters to get high res image
            images.push(src.replace(/\._AC_[a-zA-Z0-9_,]*_\./, '.'));
        }
    });
    return [...new Set(images)];
}

async function runImageSearch(q, source) {
    if (source === 'google') return { images: await searchGoogleImages(q), via: 'google' };
    if (source === 'blinkit') return { images: await searchGoogleImages(q, 'blinkit.com'), via: 'google' };
    try {
        return { images: await scrapeAmazonImages(q), via: 'amazon' };
    } catch (err) {
        if (!googleImageSearchConfigured()) throw err;
        console.warn('[app/admin/image-search] amazon scrape failed, using Google site search:', err.message);
        return { images: await searchGoogleImages(q, 'amazon.in'), via: 'google' };
    }
}

const imageSearchHandler = (fixedSource) => async (req, res) => {
    const q = String(req.query.q || '').trim();
    if (!q) return res.status(400).json({ error: 'Query parameter q required' });
    const source = fixedSource || String(req.query.source || 'amazon').toLowerCase();
    if (!['amazon', 'google', 'blinkit'].includes(source)) {
        return res.status(400).json({ error: 'source must be amazon, google or blinkit' });
    }
    try {
        const { images, via } = await runImageSearch(q, source);
        res.json({ images: images.slice(0, 10), source, via });
    } catch (err) {
        if (err instanceof ImageSearchError) {
            console.warn(`[app/admin/image-search] ${source}:`, err.message);
            return res.status(err.status).json({ error: err.message, images: [], source, ...err.extra });
        }
        console.error('[app/admin/image-search]', err);
        res.status(500).json({ error: 'Image search failed', images: [], source });
    }
};

router.get('/admin/image-search', requireAdminJwtAuth, imageSearchHandler());
router.get('/admin/amazon-search', requireAdminJwtAuth, imageSearchHandler('amazon'));

/**
 * PATCH /api/app/admin/users/:partyCode/reset-password
 * Resets a user's app password to 1234 and requires change on next login.
 */
router.patch('/admin/users/:partyCode/reset-password', requireAppAdmin('Admin'), async (req, res) => {
    const { partyCode } = req.params;
    try {
        const dbUser = await appDb.getUserByPartyCode(partyCode);
        if (!dbUser) {
            return res.status(404).json({ error: 'User has not registered in the app yet' });
        }

        const tempHash = await bcrypt.hash(TEMP_PASSWORD, BCRYPT_ROUNDS);
        await appDb.resetPassword(partyCode, tempHash);

        res.json({ success: true, message: `Password for ${partyCode} reset to 1234` });
    } catch (err) {
        console.error('[app/admin/users/reset-password]', err);
        res.status(500).json({ error: 'Failed to reset password' });
    }
});

/**
 * GET /api/app/brands
 * Returns merged brands (brands_custom overrides brands table) for the frontend.
 */
router.get('/brands', async (req, res) => {
    try {
        const [baseBrands, customBrands, productBrandsList, productMeta] = await Promise.all([
            appDb.getAllBrands(),
            appDb.getAllCustomBrands(),
            appDb.getProductBrands().catch(() => []),
            appDb.getAllProductMeta().catch(() => [])
        ]);

        // Build basepack -> brand_code map
        const bpBrandMap = {};
        productBrandsList.forEach(pb => {
            if (pb.basepack_code && pb.brand_code)
                bpBrandMap[String(pb.basepack_code).trim()] = String(pb.brand_code).trim();
        });

        // Build product_code -> brand_code map from meta overrides
        const metaBrandMap = {};
        productMeta.forEach(m => { if (m.brand_code) metaBrandMap[m.product_code] = m.brand_code; });

        // Count in-stock products per brand (reuse cached enriched products)
        const countMap = {};
        try {
            const { jsonData: enrichedProducts } = await getEnrichedProducts();

            enrichedProducts.forEach(p => {
                const brandCode = metaBrandMap[p.CODE] || bpBrandMap[p.IT_DESC2 ? String(p.IT_DESC2).trim() : ''] || '';
                if (brandCode) countMap[brandCode] = (countMap[brandCode] || 0) + 1;
            });
        } catch (e) { /* PMPL/stock unavailable — skip count filtering */ }

        // Custom brands override base brands by brand_code
        const customMap = {};
        customBrands.forEach(b => { customMap[b.brand_code] = b; });

        // Start with base brands, map to unified structure
        const merged = baseBrands.map(b => {
            const custom = customMap[b.brand_code];
            return {
                brand_code: b.brand_code,
                brand_desc: custom ? custom.brand_name : b.brand_desc,
                image_url: custom ? (custom.image_url || b.image_url) : b.image_url,
                is_custom: !!custom,
                product_count: countMap[b.brand_code] || 0
            };
        });

        // Add custom-only brands that have no base counterpart
        customBrands.forEach(b => {
            if (!merged.find(m => m.brand_code === b.brand_code)) {
                merged.push({
                    brand_code: b.brand_code,
                    brand_desc: b.brand_name,
                    image_url: b.image_url,
                    is_custom: true,
                    product_count: countMap[b.brand_code] || 0
                });
            }
        });

        // Filter out brands with no in-stock products, then sort
        const active = merged.filter(b => b.product_count > 0);
        active.sort((a, b) => (a.brand_desc || '').localeCompare(b.brand_desc || ''));
        res.json(active);
    } catch (err) {
        console.error('[app/brands]', err);
        res.status(500).json({ error: 'Failed to fetch brands' });
    }
});

/**
 * GET /api/app/admin/brands
 * Returns all brands with product counts from product_meta and base mappings.
 */
router.get('/admin/brands', requireAdminJwtAuth, async (req, res) => {
    try {
        const [baseBrands, customBrands, productsBase, productMeta] = await Promise.all([
            appDb.getAllBrands(),
            appDb.getAllCustomBrands(),
            appDb.getProductBrands().catch(() => []),
            appDb.getAllProductMeta().catch(() => [])
        ]);

        // 1. Get all products to count correctly
        let jsonData;
        try {
            jsonData = await readDbf('PMPL');
        } catch (e) {
            const dbfPath = path.join(process.env.DBF_FOLDER_PATH, 'data', 'PMPL.DBF');
            jsonData = await getDbfData(dbfPath);
        }

        // 2. Maps for quick lookup
        const metaMap = {};
        productMeta.forEach(m => metaMap[m.product_code] = m);

        const baseMap = {};
        productsBase.forEach(pb => {
            if (pb.basepack_code) baseMap[String(pb.basepack_code).trim()] = String(pb.brand_code).trim();
        });

        // 3. Count products per brand
        const brandProductCount = {};
        jsonData.forEach(p => {
            if (!p.CODE) return;
            const meta = metaMap[p.CODE];
            const basepack = p.IT_DESC2 ? String(p.IT_DESC2).trim() : null;

            // Custom brand code from meta overrides base brand code
            const brandCode = (meta && meta.brand_code) || (basepack ? baseMap[basepack] : null);

            if (brandCode) {
                brandProductCount[brandCode] = (brandProductCount[brandCode] || 0) + 1;
            }
        });

        const customMap = {};
        customBrands.forEach(b => { customMap[b.brand_code] = b; });

        const merged = baseBrands.map(b => {
            const custom = customMap[b.brand_code];
            return {
                brand_code: b.brand_code,
                brand_name: custom ? custom.brand_name : b.brand_desc,
                image_url: custom ? (custom.image_url || b.image_url) : b.image_url,
                is_custom: !!custom,
                custom_id: custom ? custom.id : null,
                product_count: brandProductCount[b.brand_code] || 0
            };
        });

        customBrands.forEach(b => {
            if (!merged.find(m => m.brand_code === b.brand_code)) {
                merged.push({
                    brand_code: b.brand_code,
                    brand_name: b.brand_name,
                    image_url: b.image_url,
                    is_custom: true,
                    custom_id: b.id,
                    product_count: brandProductCount[b.brand_code] || 0
                });
            }
        });

        merged.sort((a, b) => (a.brand_name || '').localeCompare(b.brand_name || ''));
        res.json(merged);
    } catch (err) {
        console.error('[app/admin/brands]', err);
        res.status(500).json({ error: 'Failed to fetch brands' });
    }
});

/**
 * POST /api/app/admin/brands
 * Upsert a brand into brands_custom (by brand_code).
 */
router.post('/admin/brands', requireAdminJwtAuth, async (req, res) => {
    try {
        const { brand_code, brand_name, image_url } = req.body;
        if (!brand_code || !brand_name) return res.status(400).json({ error: 'brand_code and brand_name required' });

        const existing = await appDb.getAllCustomBrands();
        const found = existing.find(b => b.brand_code === brand_code);

        if (found) {
            await appDb.updateCustomBrand(found.id, { brand_name, image_url });
        } else {
            await appDb.createCustomBrand({ brand_code, brand_name, image_url });
        }
        res.json({ success: true });
    } catch (err) {
        console.error('[app/admin/brands POST]', err);
        res.status(500).json({ error: 'Failed to upsert brand' });
    }
});

/**
 * GET /api/app/schemes/active
 * Returns active banner schemes.
 */
router.get('/schemes/active', async (req, res) => {
    try {
        const schemes = await appDb.getActiveBannerSchemes();
        const now = new Date();
        const validSchemes = schemes.filter(scheme => {
            if (scheme.start_date && new Date(scheme.start_date) > now) return false;
            if (scheme.end_date && new Date(scheme.end_date) < now) return false;
            return true;
        });
        res.json(validSchemes);
    } catch (err) {
        console.error('[app/schemes/active]', err);
        res.status(500).json({ error: 'Failed to fetch active schemes' });
    }
});

/**
 * GET /api/app/admin/schemes
 */
router.get('/admin/schemes', requireAdminJwtAuth, async (req, res) => {
    try {
        const schemes = await appDb.getAllSchemes();
        res.json(schemes);
    } catch (err) {
        console.error('[app/admin/schemes]', err);
        res.status(500).json({ error: 'Failed to fetch schemes' });
    }
});

/**
 * POST /api/app/admin/schemes
 */
router.post('/admin/schemes', requireAdminJwtAuth, async (req, res) => {
    try {
        const result = await appDb.createScheme(req.body);
        res.json({ success: true, id: result.id });
    } catch (err) {
        console.error('[app/admin/schemes POST]', err);
        res.status(500).json({ error: 'Failed to create scheme' });
    }
});

/**
 * PUT /api/app/admin/schemes/:id
 */
router.put('/admin/schemes/:id', requireAdminJwtAuth, async (req, res) => {
    try {
        const success = await appDb.updateScheme(req.params.id, req.body);
        if (!success) return res.status(404).json({ error: 'Scheme not found' });
        res.json({ success: true });
    } catch (err) {
        console.error('[app/admin/schemes PUT]', err);
        res.status(500).json({ error: 'Failed to update scheme' });
    }
});

/**
 * DELETE /api/app/admin/schemes/:id
 */
router.delete('/admin/schemes/:id', requireAdminJwtAuth, async (req, res) => {
    try {
        const success = await appDb.deleteScheme(req.params.id);
        if (!success) return res.status(404).json({ error: 'Scheme not found' });
        res.json({ success: true });
    } catch (err) {
        console.error('[app/admin/schemes DELETE]', err);
        res.status(500).json({ error: 'Failed to delete scheme' });
    }
});

// ── App Listings / Products Admin ─────────────────────────────────────────────

/**
 * GET /api/app/product-images
 * Compact { CODE: image_url } for every product that has a photo (webapp item
 * dropdown thumbnails). Matching all products to photos takes ~1s, so the map is
 * built once and reused until PMPL.json changes, a photo is edited, or 10 min pass.
 */
const IMAGE_MAP_TTL = 10 * 60 * 1000;
let _imageMapCache = null; // { map, builtAt, pmplMtime }
const invalidateImageMap = () => { _imageMapCache = null; };

async function buildProductImageMap() {
    let pmplMtime = 0;
    try { pmplMtime = (await fs.stat(dbfPath('PMPL'))).mtimeMs; } catch (e) { /* DBF fallback below */ }
    if (_imageMapCache && _imageMapCache.pmplMtime === pmplMtime && Date.now() - _imageMapCache.builtAt < IMAGE_MAP_TTL) {
        return _imageMapCache;
    }

    let products;
    try {
        products = await readDbf('PMPL');
    } catch (e) {
        products = await getDbfData(path.join(process.env.DBF_FOLDER_PATH, 'data', 'PMPL.DBF'));
    }
    const [productImages, productMeta] = await Promise.all([
        appDb.getAllProductImages().catch(() => []),
        appDb.getAllProductMeta().catch(() => []),
    ]);
    const metaMap = {};
    productMeta.forEach(m => { metaMap[m.product_code] = m; });

    // Same matching rules as /admin/products
    const findImage = (productName, code, basepack) => {
        if (!productName) return null;
        const name = productName.toUpperCase().trim();
        for (const img of productImages) {
            if (basepack && img.basepack_code && String(img.basepack_code).trim() === String(basepack).trim()) return img.image_url;
            if (img.basepack_code && code && String(img.basepack_code).trim() === String(code).trim()) return img.image_url;
            if (!img.itemvarient_desc) continue;
            const desc = img.itemvarient_desc.toUpperCase().trim();
            const matchLen = Math.min(12, name.length, desc.length);
            if (matchLen >= 8 && name.substring(0, matchLen) === desc.substring(0, matchLen)) return img.image_url;
        }
        return null;
    };

    const map = {};
    for (const p of products) {
        if (!p.CODE || !p.PRODUCT) continue;
        const img = (metaMap[p.CODE] && metaMap[p.CODE].image_url) || findImage(p.PRODUCT, p.CODE, p.IT_DESC2);
        if (img) map[p.CODE] = img;
    }
    _imageMapCache = { map, builtAt: Date.now(), pmplMtime };
    return _imageMapCache;
}

router.get('/product-images', async (req, res) => {
    try {
        const { map } = await buildProductImageMap();
        res.set('Cache-Control', 'no-cache'); // always revalidate; unchanged map → 304 via ETag
        res.json(map);
    } catch (err) {
        console.error('[app/product-images]', err);
        res.status(500).json({ error: 'Failed to fetch product images' });
    }
});

/**
 * GET /api/app/admin/products
 */
router.get('/admin/products', requireAdminJwtAuth, async (req, res) => {
    try {
        let jsonData;
        try {
            jsonData = await readDbf('PMPL');
        } catch (e) {
            const dbfPath = path.join(process.env.DBF_FOLDER_PATH, 'data', 'PMPL.DBF');
            jsonData = await getDbfData(dbfPath);
        }

        // Get product brands mapping
        const productBrandsList = await appDb.getProductBrands().catch(() => []);
        const productBrandMap = {};
        productBrandsList.forEach(pb => {
            if (pb.basepack_code && pb.brand_code) {
                productBrandMap[String(pb.basepack_code).trim()] = String(pb.brand_code).trim();
            }
        });

        const productImages = await appDb.getAllProductImages().catch(() => []);

        const findImage = (productName, code, basepack) => {
            if (!productName) return null;
            const name = productName.toUpperCase().trim();
            for (const img of productImages) {
                if (basepack && img.basepack_code && String(img.basepack_code).trim() === String(basepack).trim()) {
                    return img.image_url;
                }
                if (img.basepack_code && code && String(img.basepack_code).trim() === String(code).trim()) {
                    return img.image_url;
                }
                if (!img.itemvarient_desc) continue;
                const desc = img.itemvarient_desc.toUpperCase().trim();
                const matchLen = Math.min(12, name.length, desc.length);
                if (matchLen >= 8 && name.substring(0, matchLen) === desc.substring(0, matchLen)) {
                    return img.image_url;
                }
            }
            return null;
        };

        const productMeta = await appDb.getAllProductMeta().catch(() => []);
        const metaMap = {};
        productMeta.forEach(m => {
            metaMap[m.product_code] = m;
        });

        // We only show active products usually, but admin should see all
        // Let's filter out products with empty CODE or PRODUCT just to be safe
        jsonData = jsonData.filter(p => p.PRODUCT && p.CODE && p.PRODUCT.trim() !== '');

        const results = jsonData.map(p => {
            const meta = metaMap[p.CODE] || {};
            const img = meta.image_url || findImage(p.PRODUCT, p.CODE, p.IT_DESC2);
            return {
                CODE: p.CODE,
                PRODUCT: p.PRODUCT,
                UNIT_1: p.UNIT_1,
                UNIT_2: p.UNIT_2,
                MULT_F: p.MULT_F,
                RATE1: p.RATE1,
                MRP1: p.MRP1,
                PACK: p.PACK,
                nickname: meta.nickname || '',
                brand_code: meta.brand_code || productBrandMap[p.IT_DESC2 ? String(p.IT_DESC2).trim() : ''] || '',
                image_url: img || ''
            };
        });

        res.json(results);
    } catch (err) {
        console.error('[app/admin/products]', err);
        res.status(500).json({ error: 'Failed to fetch products' });
    }
});

/**
 * PUT /api/app/admin/products/:code/meta
 */
router.put('/admin/products/:code/meta', requireAdminJwtAuth, async (req, res) => {
    try {
        const product_code = req.params.code;
        await appDb.upsertProductMeta(product_code, req.body);
        invalidateImageMap();
        res.json({ success: true });
    } catch (err) {
        console.error('[app/admin/products/:code/meta]', err);
        res.status(500).json({ error: 'Failed to update product meta' });
    }
});

// ── Brand auto-allocation ─────────────────────────────────────────────────────

/**
 * GET /api/app/admin/brand-auto
 * Last run summary + the review list (suggested / unknown / recently applied).
 */
router.get('/admin/brand-auto', requireAdminJwtAuth, async (req, res) => {
    try {
        const rows = await appDb.getBrandAutoLog();
        res.json({
            running: brandAuto.isBrandAutoRunning(),
            lastRun: brandAuto.getLastBrandAutoRun(),
            searchEnabled: !!process.env.SERPER_API_KEY,
            rows,
        });
    } catch (err) {
        console.error('[app/admin/brand-auto]', err);
        res.status(500).json({ error: 'Failed to load brand auto-allocation' });
    }
});

/**
 * POST /api/app/admin/brand-auto/run   body: { dryRun?: boolean }
 * Runs the job now. dryRun returns what it would do without saving (and
 * without the web search step).
 */
router.post('/admin/brand-auto/run', requireAdminJwtAuth, async (req, res) => {
    try {
        const dryRun = !!(req.body && req.body.dryRun);
        // Preview skips the web search step so it never spends search credits
        const summary = await brandAuto.runBrandAutoAssign(dryRun ? { apply: false, search: false } : {});
        res.json(dryRun ? summary : { ...summary, rows: undefined });
    } catch (err) {
        console.error('[app/admin/brand-auto/run]', err);
        res.status(500).json({ error: 'Brand auto-allocation failed: ' + err.message });
    }
});

/**
 * POST /api/app/admin/brand-auto/:code/approve   body: { brand_code?: string }
 * Accepts the suggested brand (or the one given) for a product.
 */
router.post('/admin/brand-auto/:code/approve', requireAdminJwtAuth, async (req, res) => {
    try {
        const code = req.params.code;
        let brand_code = req.body && req.body.brand_code;
        if (!brand_code) {
            const row = (await appDb.getBrandAutoLog()).find(r => r.product_code === code);
            brand_code = row && row.brand_code;
        }
        if (!brand_code) return res.status(400).json({ error: 'No brand to apply' });
        await appDb.upsertProductMeta(code, { brand_code });
        await appDb.setBrandAutoStatus(code, 'applied', brand_code);
        res.json({ success: true, brand_code });
    } catch (err) {
        console.error('[app/admin/brand-auto/approve]', err);
        res.status(500).json({ error: 'Failed to apply brand' });
    }
});

/**
 * POST /api/app/admin/brand-auto/:code/reject
 * Turns the suggestion down; the job will not suggest a brand for it again.
 */
router.post('/admin/brand-auto/:code/reject', requireAdminJwtAuth, async (req, res) => {
    try {
        await appDb.setBrandAutoStatus(req.params.code, 'rejected');
        res.json({ success: true });
    } catch (err) {
        console.error('[app/admin/brand-auto/reject]', err);
        res.status(500).json({ error: 'Failed to reject suggestion' });
    }
});

// ── Custom Brands Admin ───────────────────────────────────────────────────────

/**
 * GET /api/app/admin/brands_custom
 */
router.get('/admin/brands_custom', requireAdminJwtAuth, async (req, res) => {
    try {
        const brands = await appDb.getAllCustomBrands();
        res.json(brands);
    } catch (err) {
        console.error('[app/admin/brands_custom]', err);
        res.status(500).json({ error: 'Failed to fetch custom brands' });
    }
});

/**
 * POST /api/app/admin/brands_custom
 */
router.post('/admin/brands_custom', requireAdminJwtAuth, async (req, res) => {
    try {
        const result = await appDb.createCustomBrand(req.body);
        res.json({ success: true, id: result.id });
    } catch (err) {
        console.error('[app/admin/brands_custom POST]', err);
        res.status(500).json({ error: 'Failed to create custom brand' });
    }
});

/**
 * PUT /api/app/admin/brands_custom/:id
 */
router.put('/admin/brands_custom/:id', requireAdminJwtAuth, async (req, res) => {
    try {
        const success = await appDb.updateCustomBrand(req.params.id, req.body);
        if (!success) return res.status(404).json({ error: 'Brand not found' });
        res.json({ success: true });
    } catch (err) {
        console.error('[app/admin/brands_custom PUT]', err);
        res.status(500).json({ error: 'Failed to update custom brand' });
    }
});

/**
 * DELETE /api/app/admin/brands_custom/:id
 */
router.delete('/admin/brands_custom/:id', requireAdminJwtAuth, async (req, res) => {
    try {
        const success = await appDb.deleteCustomBrand(req.params.id);
        if (!success) return res.status(404).json({ error: 'Brand not found' });
        res.json({ success: true });
    } catch (err) {
        console.error('[app/admin/brands_custom DELETE]', err);
        res.status(500).json({ error: 'Failed to delete custom brand' });
    }
});

// ── Facebook / Meta Catalogue Feed ───────────────────────────────────────────
//
// These three public (no-auth) routes expose the product catalogue in formats
// that Meta Commerce Manager can consume on a daily schedule.
//
//   GET /api/app/facebook-feed.csv   – CSV feed (recommended for Commerce Manager)
//   GET /api/app/facebook-feed.xml   – RSS 2.0 / Google Base XML feed (alternative)
//   GET /api/app/facebook-feed/status – Diagnostics: item counts and skip reasons
//
// Configuration via env vars:
//   FEED_SITE_BASE   – storefront base URL  (default https://app.ekta-enterprises.com)
//   FEED_PRICE_MODE  – "rate" (default, MRP struck through) | "mrp" (hide distributor rate)
//
// Meta requirements:
//   - id, title, description, availability, condition, price, link, image_link are mandatory
//   - Items without image_link are skipped (Meta rejects them anyway)
//   - Items with price=0 are skipped (non-product rows like FREIGHT & HAMALI)
// ─────────────────────────────────────────────────────────────────────────────

const FEED_SITE_BASE = process.env.FEED_SITE_BASE || 'https://app.ekta-enterprises.com';
const FEED_PRICE_MODE = process.env.FEED_PRICE_MODE || 'rate'; // 'rate' | 'mrp'
const FEED_CACHE_TTL_MS = 10 * 60 * 1000; // 10 minutes

let _feedCache = null;
let _feedCacheTime = 0;

/**
 * Title-case a string (first letter of every word capitalised).
 */
function toTitleCase(str) {
    if (!str) return '';
    return str.replace(/\w\S*/g, (w) => w.charAt(0).toUpperCase() + w.slice(1).toLowerCase());
}

/**
 * Escape a string for safe CSV embedding (RFC 4180).
 */
function csvEscape(v) {
    if (v == null) return '';
    const s = String(v).replace(/"/g, '""');
    return /[",\r\n]/.test(s) ? `"${s}"` : s;
}

/**
 * Escape a string for safe XML embedding.
 */
function xmlEscape(v) {
    if (v == null) return '';
    return String(v)
        .replace(/&/g, '&amp;')
        .replace(/</g, '&lt;')
        .replace(/>/g, '&gt;')
        .replace(/"/g, '&quot;')
        .replace(/'/g, '&apos;');
}

/**
 * Build the feed item list from the enriched product cache.
 * Returns { items, skipped } where `skipped` is an array of
 * { code, reason } objects for diagnostics.
 */
async function buildFeedItems() {
    const now = Date.now();
    if (_feedCache && now - _feedCacheTime < FEED_CACHE_TTL_MS) {
        return _feedCache;
    }

    // Use getProductsWithImages() so image_url is already attached —
    // getEnrichedProducts() returns raw PMPL rows without images.
    const products = await getProductsWithImages();

    const items = [];
    const skipped = [];

    for (const p of products) {
        const code = (p.CODE || '').trim();
        if (!code) { skipped.push({ code: '(empty)', reason: 'No product code' }); continue; }

        // Price guard
        const rate = parseFloat(p.RATE1 || '0') || 0;
        const mrp = parseFloat(p.MRP1 || '0') || 0;
        if (rate <= 0 && mrp <= 0) {
            skipped.push({ code, reason: 'price is zero' });
            continue;
        }

        // Image is mandatory for Meta
        const imageUrl = p.image_url || p.IMAGE_URL || '';
        if (!imageUrl) {
            skipped.push({ code, reason: 'no image_url' });
            continue;
        }

        // Determine price / sale_price
        const effectiveMrp = mrp > 0 ? mrp : rate;
        const effectiveRate = rate > 0 ? rate : mrp;

        let price, salePrice;
        if (FEED_PRICE_MODE === 'mrp') {
            price = effectiveMrp;
            salePrice = null;
        } else {
            // "rate" mode: show MRP as price (struck-through), RATE1 as sale_price
            price = effectiveMrp > effectiveRate ? effectiveMrp : effectiveRate;
            salePrice = effectiveMrp > effectiveRate ? effectiveRate : null;
        }

        // Brand lookup: brand_name comes from the maintained brand_code -> brand_desc
        // system (same data as GET /api/app/brands). Deliberately NOT falling back to
        // the raw PMPL "BRAND" field — that's a stale legacy field (values like
        // KKHO/DETS/CPD/BEVS/HFD/PP/ODL/OND) unrelated to the real brand system and
        // was silently overriding brand_name for every unmapped product.
        const brand = p.brand_name || 'Ekta Enterprises';

        // Build description
        const packInfo = [p.PACK, p.UNIT_1, p.UNIT_2].filter(Boolean).join(' | ');
        const desc = [
            toTitleCase(p.PRODUCT || code),
            packInfo ? `Pack: ${packInfo}` : '',
            `Code: ${code}`,
        ].filter(Boolean).join('. ');

        // Availability
        const stock = typeof p.stock === 'number' ? p.stock : parseInt(p.stock || '0', 10);
        const availability = stock > 0 ? 'in stock' : 'out of stock';

        items.push({
            id: code.substring(0, 100),
            title: toTitleCase(p.PRODUCT || code).substring(0, 200),
            description: desc.substring(0, 9999),
            availability,
            condition: 'new',
            price: `${price.toFixed(2)} INR`,
            sale_price: salePrice != null ? `${salePrice.toFixed(2)} INR` : null,
            link: `${FEED_SITE_BASE}/product/${encodeURIComponent(code)}`,
            image_link: imageUrl,
            brand: brand.substring(0, 100),
            quantity_to_sell_on_facebook: Math.max(0, Math.floor(stock)),
        });
    }

    const result = { items, skipped, builtAt: new Date().toISOString(), total: products.length };

    // Safety guard: if images are suddenly missing from all products, refuse to
    // cache and serve a zero-item feed. A 503 is safer than wiping Meta's catalogue.
    if (products.length > 0 && items.length === 0) {
        const err = new Error(
            `[facebook-feed] Refusing to cache: 0 of ${products.length} products published (all skipped). ` +
            `Skip reasons: ${JSON.stringify(result.skipped.reduce((a, s) => { a[s.reason] = (a[s.reason] || 0) + 1; return a; }, {}))}`
        );
        console.error(err.message);
        // Don't update cache — let next request retry
        throw err;
    }

    _feedCache = result;
    _feedCacheTime = now;
    console.log(`[facebook-feed] Built: ${items.length} items published, ${skipped.length} skipped`);
    return result;
}

/**
 * GET /api/app/facebook-feed.csv
 * Returns a Meta-spec CSV product feed.
 * PUBLIC — no auth required (Meta's crawler is unauthenticated).
 */
router.get('/facebook-feed.csv', async (req, res) => {
    try {
        const { items } = await buildFeedItems();

        if (!items.length) {
            return res.status(503).json({ error: 'Feed has 0 items — refusing to serve. Check /facebook-feed/status for skip reasons.' });
        }

        const COLS = ['id', 'title', 'description', 'availability', 'condition', 'price', 'sale_price', 'link', 'image_link', 'brand', 'quantity_to_sell_on_facebook'];

        const rows = [
            COLS.join(','),
            ...items.map(item =>
                COLS.map(col => csvEscape(item[col] != null ? item[col] : '')).join(',')
            ),
        ];

        res.setHeader('Content-Type', 'text/csv; charset=utf-8');
        res.setHeader('Content-Disposition', 'attachment; filename="ekta-facebook-catalogue.csv"');
        res.setHeader('Cache-Control', 'public, max-age=600'); // 10-min browser/CDN cache
        res.send(rows.join('\r\n'));
    } catch (err) {
        console.error('[facebook-feed.csv]', err);
        res.status(503).json({ error: 'Feed generation failed', detail: err.message });
    }
});

/**
 * GET /api/app/facebook-feed.xml
 * Returns an RSS 2.0 / Google Base XML product feed (alternative format).
 * PUBLIC — no auth required.
 */
router.get('/facebook-feed.xml', async (req, res) => {
    try {
        const { items } = await buildFeedItems();

        if (!items.length) {
            return res.status(503).json({ error: 'Feed has 0 items — refusing to serve. Check /facebook-feed/status for skip reasons.' });
        }

        const itemsXml = items.map(item => {
            const salePriceLine = item.sale_price
                ? `\n    <g:sale_price>${xmlEscape(item.sale_price)}</g:sale_price>`
                : '';
            return `  <item>
    <g:id>${xmlEscape(item.id)}</g:id>
    <g:title>${xmlEscape(item.title)}</g:title>
    <g:description>${xmlEscape(item.description)}</g:description>
    <g:link>${xmlEscape(item.link)}</g:link>
    <g:image_link>${xmlEscape(item.image_link)}</g:image_link>
    <g:availability>${xmlEscape(item.availability)}</g:availability>
    <g:condition>${xmlEscape(item.condition)}</g:condition>
    <g:price>${xmlEscape(item.price)}</g:price>${salePriceLine}
    <g:brand>${xmlEscape(item.brand)}</g:brand>
    <g:quantity_to_sell_on_facebook>${item.quantity_to_sell_on_facebook}</g:quantity_to_sell_on_facebook>
  </item>`;
        }).join('\n');

        const xml = `<?xml version="1.0" encoding="UTF-8"?>
<rss xmlns:g="http://base.google.com/ns/1.0" version="2.0">
  <channel>
    <title>Ekta Enterprises Product Catalogue</title>
    <link>${FEED_SITE_BASE}</link>
    <description>FMCG product catalogue for Meta Commerce Manager</description>
${itemsXml}
  </channel>
</rss>`;

        res.setHeader('Content-Type', 'application/xml; charset=utf-8');
        res.setHeader('Cache-Control', 'public, max-age=600');
        res.send(xml);
    } catch (err) {
        console.error('[facebook-feed.xml]', err);
        res.status(503).json({ error: 'Feed generation failed', detail: err.message });
    }
});


/**
 * GET /api/app/facebook-feed/status
 * Diagnostic endpoint — returns item counts, skip reasons, and cache age.
 * PUBLIC — safe to expose (no sensitive data).
 */
router.get('/facebook-feed/status', async (req, res) => {
    try {
        const { items, skipped, builtAt, total } = await buildFeedItems();

        // Group skip reasons
        const skipReasons = {};
        for (const s of skipped) {
            skipReasons[s.reason] = (skipReasons[s.reason] || 0) + 1;
        }

        res.json({
            status: 'ok',
            builtAt,
            totalProductsInCache: total,
            publishedItems: items.length,
            skippedItems: skipped.length,
            skipReasons,
            feedUrls: {
                csv: `${FEED_SITE_BASE.replace('app.', 'server.')}/api/app/facebook-feed.csv`,
                xml: `${FEED_SITE_BASE.replace('app.', 'server.')}/api/app/facebook-feed.xml`,
            },
            config: {
                FEED_SITE_BASE,
                FEED_PRICE_MODE,
            },
        });
    } catch (err) {
        console.error('[facebook-feed/status]', err);
        res.status(500).json({ error: err.message });
    }
});

// In-app promotion popups (admin Notification Suite -> customer app)
require('./promotions')(router, { requireAppAuth, requireAdminJwtAuth });

// Profile page: unpaid bills, year-wise ledger, settings, devices, requests
require('./profile')(router, { requireAppAuth });

// Activity tracking (Order Now taps, live page activity) — app/src/lib/track.ts
require('./tracking')(router, { requireAdminJwtAuth });

// Scheduled festival themes (admin Notification Suite -> customer app home page)
require('./festivalThemes')(router, { requireAdminJwtAuth });

module.exports = router;