/**
 * brandAutoAssign.js — fills in missing product brands automatically.
 *
 * For every PMPL product with no brand (no product_meta.brand_code and no
 * basepack mapping) it tries, in order:
 *   1. sibling   – another SKU with the same name apart from pack size has a brand
 *   2. learned   – products in the same company starting with the same word(s)
 *                  (or with the same PMPL BRAND field) all have one brand
 *   3. name      – a brand name (or a known short form) appears in the product name
 *   4. search    – Google result titles for the product name mention one brand
 *                  (Serper, in-stock products only, at most once every 30 days)
 *
 * Every match is checked against the product's company (PMPL C_CODE): a brand
 * that company has never sold, or two steps disagreeing, makes it a suggestion
 * for review instead of an automatic assignment.
 */

const axios = require('axios');
const appDb = require('../db/app/appDb');
const fs = require('fs').promises;
const { readDbf, dbfPath } = require('./dbfTable');

const SEARCH_RETRY_DAYS = 30;
const SEARCH_DELAY_MS = 400;
const MAX_SEARCHES_PER_RUN = 200;

// Short forms seen in ERP item names → brand name (matched by name, so the
// brand codes don't need to be hardcoded). Missing brands are skipped.
const ALIASES = {
    'MK': 'MAHAKOSH',
    'CIN': 'CINTHOL',
    'NO1': 'GODREJ NO 1',
    'GK': 'GOOD KNIGHT',
    'AER': 'GODREJ AER',
    'AERPWRPCKT': 'GODREJ AER',
    'GODMAGIC': 'GODREJ MAGIC',
    'GODPROTEKT': 'GODREJ PROTEKT',
    'EXPCRM': 'GODREJ EXPERT',
    'KEO': 'KEO KARPIN',
    'VAS': 'VASELINE',
    'KRACKJACK': 'PARLE',
    '20 20': 'PARLE',
};

// Words that describe the pack, not the product. Dropped (with every token
// containing a digit) when comparing sibling SKUs.
const PACK_WORDS = new Set([
    'NEW', 'OFFER', 'PACK', 'PKT', 'P', 'M', 'N', 'X', 'RS', 'NP', 'PC', 'PCR', 'SINGLE', 'FREE',
    'MRP', 'JAR', 'TIN', 'BOTTLE', 'BOTT', 'BOT', 'B', 'POUCH', 'BOX', 'BAG', 'SACHET', 'LTR', 'LT',
    'L', 'ML', 'KG', 'G', 'GM', 'GMS', 'S', 'HW', 'ROI', 'RST', 'RNF', 'PO', 'BT', 'NBLK', 'MRP',
]);

// Ledger lines that are not products: never matched or searched.
const NON_PRODUCT = /\b(FREIGHT|HAMALI|INSURANCE|DISPLAY|DAMAGE|EXPIRY|EXPARI|DISCOUNT|TRANSPORT|CARTAGE|ROUND ?OFF)\b/;

const norm = (s) => String(s || '').toUpperCase().replace(/&/g, ' AND ').replace(/[^A-Z0-9]+/g, ' ').trim();
const tokens = (s) => norm(s).split(' ').filter(Boolean);
// Name words that contain digits but are part of a name (NO1, GNO1), not a size.
const KEEP_TOKENS = new Set(['NO1', 'GNO1']);
const baseTokens = (name) => tokens(name).filter(t =>
    KEEP_TOKENS.has(t) || (!/\d/.test(t) && !PACK_WORDS.has(t)));

/** brand_code → display name, custom brands overriding base brands. */
async function loadBrandNames() {
    const [base, custom] = await Promise.all([
        appDb.getAllBrands().catch(() => []),
        appDb.getAllCustomBrands().catch(() => []),
    ]);
    const names = {};
    base.forEach(b => { if (b.brand_code) names[b.brand_code] = b.brand_desc || b.brand_code; });
    custom.forEach(b => { if (b.brand_code) names[b.brand_code] = b.brand_name || b.brand_code; });
    return names;
}

/**
 * Finds the brand named in a piece of text. Returns a brand_code, or null when
 * none or two different brands of the same length match.
 */
function makeNameMatcher(brandNames) {
    const entries = []; // { toks, code }
    const byName = {};
    for (const [code, name] of Object.entries(brandNames)) {
        const toks = tokens(name);
        if (!toks.length) continue;
        entries.push({ toks, code });
        byName[toks.join(' ')] = code;
        if (toks.length > 1) entries.push({ toks: [toks.join('')], code }); // CLOSE UP → CLOSEUP
    }
    for (const [alias, name] of Object.entries(ALIASES)) {
        const code = byName[tokens(name).join(' ')];
        if (code) entries.push({ toks: tokens(alias), code });
    }

    return (text) => {
        const t = tokens(text);
        let best = null, bestLen = 0, tie = false;
        for (const e of entries) {
            const n = e.toks.length;
            let found = false;
            for (let i = 0; i + n <= t.length && !found; i++) {
                found = e.toks.every((tok, j) => t[i + j] === tok);
            }
            // A long single word may be glued to the rest (GODPROTEKTNEEM9GM110)
            if (!found && n === 1 && e.toks[0].length >= 6) {
                found = t.some(tok => tok.length > e.toks[0].length && tok.startsWith(e.toks[0]));
            }
            if (!found) continue;
            // Longer names win (BABY DOVE over DOVE); compare by characters
            const len = e.toks.join(' ').length;
            if (len > bestLen) { best = e.code; bestLen = len; tie = false; }
            else if (len === bestLen && e.code !== best) tie = true;
        }
        return tie ? null : best;
    };
}

/** Tally helper: key → { brand → count } */
function addVote(map, key, brand) {
    if (!key) return;
    const m = map.get(key) || {};
    m[brand] = (m[brand] || 0) + 1;
    map.set(key, m);
}

/** Returns { brand, count, share } for the winning brand under key, or null. */
function topVote(map, key) {
    const m = key && map.get(key);
    if (!m) return null;
    let brand = null, count = 0, total = 0;
    for (const [b, c] of Object.entries(m)) {
        total += c;
        if (c > count) { brand = b; count = c; }
    }
    return { brand, count, share: count / total };
}

/**
 * Works out brands for every product that has none, without writing anything.
 *
 * products:    PMPL rows
 * knownBrand:  (product) → brand_code or '' (the current resolution)
 * brandNames:  brand_code → name
 * Returns [{ product, brand_code, method, confident, detail }] for unresolved
 * products (brand_code null when nothing was found).
 */
function resolveOffline(products, knownBrand, brandNames) {
    const matchName = makeNameMatcher(brandNames);
    const co = (p) => String(p.C_CODE || '').trim();

    const siblingFull = new Map();
    const sibling3 = new Map();
    const prefix2 = new Map();
    const prefix1 = new Map();
    const brandField = new Map();
    const companyBrands = new Map(); // C_CODE → Set(brand)

    for (const p of products) {
        const b = knownBrand(p);
        if (!b) continue;
        const c = co(p);
        const bt = baseTokens(p.PRODUCT);
        if (bt.length) addVote(siblingFull, c + '|' + bt.join(' '), b);
        if (bt.length >= 3) addVote(sibling3, c + '|' + bt.slice(0, 3).join(' '), b);
        if (bt.length >= 2) addVote(prefix2, c + '|' + bt.slice(0, 2).join(' '), b);
        if (bt.length >= 1) addVote(prefix1, c + '|' + bt[0], b);
        const bf = String(p.BRAND || '').trim().toUpperCase();
        if (bf) addVote(brandField, c + '|' + bf, b);
        if (!companyBrands.has(c)) companyBrands.set(c, new Set());
        companyBrands.get(c).add(b);
    }

    const results = [];
    for (const p of products) {
        if (knownBrand(p)) continue;
        if (NON_PRODUCT.test(norm(p.PRODUCT))) {
            results.push({ product: p, brand_code: null, method: null, confident: false, detail: 'not a product', nonProduct: true });
            continue;
        }
        const c = co(p);
        const bt = baseTokens(p.PRODUCT);
        const brandsOfCompany = companyBrands.get(c);
        const fitsCompany = (b) => !brandsOfCompany || brandsOfCompany.has(b);

        let pick = null; // { brand_code, method, detail, strong }

        // 1. Sibling SKUs (same name apart from size/pack words)
        const sibKeys = [];
        if (bt.length) sibKeys.push(c + '|' + bt.join(' '));
        if (bt.length >= 3) sibKeys.push(c + '|' + bt.slice(0, 3).join(' '));
        for (const key of sibKeys) {
            const v = topVote(key === sibKeys[0] ? siblingFull : sibling3, key);
            if (v && v.share === 1 && (bt.length >= 2 || v.count >= 2)) {
                pick = { brand_code: v.brand, method: 'sibling', detail: `${v.count} similar SKU(s): "${key.split('|')[1]}"` };
                break;
            }
        }

        // 2. Learned from products already branded in the same company
        if (!pick) {
            const tries = [];
            if (bt.length >= 2) tries.push([prefix2, c + '|' + bt.slice(0, 2).join(' '), 2, 'starts with']);
            if (bt.length >= 1) tries.push([prefix1, c + '|' + bt[0], 3, 'starts with']);
            const bf = String(p.BRAND || '').trim().toUpperCase();
            if (bf) tries.push([brandField, c + '|' + bf, 3, 'PMPL brand field']);
            for (const [map, key, minCount, label] of tries) {
                const v = topVote(map, key);
                if (v && v.count >= minCount && v.share >= 0.9) {
                    pick = { brand_code: v.brand, method: 'learned', detail: `${label} "${key.split('|')[1]}" → ${v.count} product(s)` };
                    break;
                }
            }
        }

        // 3. Brand name inside the product name
        const named = matchName(p.PRODUCT);
        let conflict = false;
        if (!pick && named) {
            pick = { brand_code: named, method: 'name', detail: `name contains "${brandNames[named] || named}"` };
        } else if (pick && named && named !== pick.brand_code) {
            conflict = true;
        }

        if (!pick) {
            results.push({ product: p, brand_code: null, method: null, confident: false, detail: 'no match' });
            continue;
        }
        const companyOk = fitsCompany(pick.brand_code);
        let detail = pick.detail;
        if (conflict) detail += `; but name suggests ${brandNames[named] || named}`;
        if (!companyOk) detail += `; company ${c || '(none)'} has no other ${brandNames[pick.brand_code] || pick.brand_code} items`;
        results.push({ product: p, brand_code: pick.brand_code, method: pick.method, confident: companyOk && !conflict, detail });
    }
    return { results, matchName, companyBrands };
}

/** Step 4: Google result titles → brand votes. */
async function searchBrand(product, matchName, brandNames, companyBrands) {
    const q = baseTokens(product.PRODUCT).join(' ') || norm(product.PRODUCT);
    const response = await axios.post('https://google.serper.dev/search', { q, gl: 'in', num: 10 }, {
        headers: { 'X-API-KEY': process.env.SERPER_API_KEY, 'Content-Type': 'application/json' },
        timeout: 15000,
        validateStatus: () => true,
    });
    if (response.status !== 200) {
        const reason = response.data && response.data.message;
        throw new Error(`search failed (${response.status})${reason ? ': ' + reason : ''}`);
    }
    const items = (response.data && response.data.organic) || [];
    const votes = {};
    let matched = 0;
    for (const it of items) {
        const b = matchName(`${it.title || ''}`);
        if (!b) continue;
        votes[b] = (votes[b] || 0) + 1;
        matched++;
    }
    let brand = null, count = 0;
    for (const [b, c] of Object.entries(votes)) if (c > count) { brand = b; count = c; }
    if (!brand || count < 2 || count / matched < 0.6) {
        return { brand_code: null, detail: `search "${q}": no clear brand in ${items.length} results` };
    }
    const brandsOfCompany = companyBrands.get(String(product.C_CODE || '').trim());
    const companyOk = !brandsOfCompany || brandsOfCompany.has(brand);
    const strong = count >= 3 && count / matched >= 0.75;
    return {
        brand_code: brand,
        confident: strong && companyOk,
        detail: `search "${q}": ${count} of ${items.length} results say ${brandNames[brand] || brand}`
            + (companyOk ? '' : `; company has no other ${brandNames[brand] || brand} items`),
    };
}

let _running = null;
let _lastRun = null;

/**
 * Runs the whole job.
 * opts.apply      – write results (default true). false = dry run, nothing saved.
 * opts.search     – allow step 4 (default: when SERPER_API_KEY is set)
 * opts.inStockCodes – Set of product codes in stock; step 4 only runs for these.
 *                     When omitted it is worked out from current stock.
 */
async function runBrandAutoAssign(opts = {}) {
    if (_running) return _running;
    _running = (async () => {
        const started = Date.now();
        const apply = opts.apply !== false;
        const allowSearch = opts.search !== undefined ? !!opts.search : !!process.env.SERPER_API_KEY;

        const products = (await readDbf('PMPL')).filter(p => p.CODE && p.PRODUCT && String(p.PRODUCT).trim());
        const [pbList, meta, brandNames, log] = await Promise.all([
            appDb.getProductBrands().catch(() => []),
            appDb.getAllProductMeta().catch(() => []),
            loadBrandNames(),
            appDb.getBrandAutoLog().catch(() => []),
        ]);
        const bpMap = {};
        pbList.forEach(r => { if (r.basepack_code && r.brand_code) bpMap[String(r.basepack_code).trim()] = String(r.brand_code).trim(); });
        const metaBrand = {};
        meta.forEach(m => { if (m.brand_code) metaBrand[m.product_code] = m.brand_code; });
        const knownBrand = (p) => metaBrand[p.CODE] || bpMap[String(p.IT_DESC2 || '').trim()] || '';
        const logMap = {};
        log.forEach(r => { logMap[r.product_code] = r; });

        const { results, matchName, companyBrands } = resolveOffline(products, knownBrand, brandNames);

        let inStock = opts.inStockCodes;
        if (allowSearch && !inStock) {
            const stock = await require('../routes/stock').calculateCurrentStock();
            inStock = new Set(Object.keys(stock).filter(code =>
                Object.values(stock[code] || {}).reduce((s, q) => s + (q || 0), 0) > 0));
        }

        const summary = { checked: results.length, applied: 0, suggested: 0, unknown: 0, skipped: 0, searched: 0, searchErrors: 0, rows: [] };
        const now = new Date().toISOString();
        const retryBefore = Date.now() - SEARCH_RETRY_DAYS * 86400000;

        for (const r of results) {
            const p = r.product;
            const prev = logMap[p.CODE];
            // Rejected by the admin: leave it alone until they assign a brand themselves
            if (prev && prev.status === 'rejected') { summary.skipped++; continue; }

            let { brand_code, method, confident, detail } = r;
            let searched_at = null;

            if (!brand_code && !r.nonProduct && allowSearch && inStock && inStock.has(p.CODE) && summary.searched < MAX_SEARCHES_PER_RUN) {
                const lastSearch = prev && prev.searched_at ? Date.parse(prev.searched_at) : 0;
                if (!lastSearch || lastSearch < retryBefore) {
                    try {
                        const s = await searchBrand(p, matchName, brandNames, companyBrands);
                        summary.searched++;
                        searched_at = now;
                        detail = s.detail;
                        if (s.brand_code) { brand_code = s.brand_code; method = 'search'; confident = s.confident; }
                        await new Promise(res => setTimeout(res, SEARCH_DELAY_MS));
                    } catch (err) {
                        summary.searchErrors++;
                        detail = `search error: ${err.message}`;
                    }
                } else if (prev) {
                    detail = prev.detail; // keep the last search's explanation
                }
            }

            const status = !brand_code ? 'unknown' : confident ? 'applied' : 'suggested';
            summary[status]++;
            const row = {
                product_code: p.CODE,
                product_name: String(p.PRODUCT).trim(),
                brand_code,
                brand_name: brand_code ? (brandNames[brand_code] || brand_code) : null,
                method,
                status,
                detail,
                searched_at,
            };
            summary.rows.push(row);

            if (apply) {
                if (status === 'applied') await appDb.upsertProductMeta(p.CODE, { brand_code });
                await appDb.upsertBrandAutoLog(row);
            }
        }

        summary.ms = Date.now() - started;
        summary.dryRun = !apply;
        summary.at = now;
        if (apply) {
            // Products that got a brand some other way (e.g. edited by hand) no
            // longer need review: drop their old suggested/unknown rows.
            const stillMissing = new Set(results.map(r => r.product.CODE));
            const stale = log.filter(r => (r.status === 'suggested' || r.status === 'unknown' || r.status === 'rejected')
                && !stillMissing.has(r.product_code)).map(r => r.product_code);
            if (stale.length) await appDb.deleteBrandAutoLog(stale);
            _lastRun = { ...summary, rows: undefined };
            console.log(`[brand-auto] checked ${summary.checked}: applied ${summary.applied}, suggested ${summary.suggested}, unknown ${summary.unknown}, searched ${summary.searched} (${summary.ms} ms)`);
        }
        return summary;
    })();
    try { return await _running; } finally { _running = null; }
}

let _scheduled = null;
let _lastPmplMtime = null;
/**
 * Debounced background run. Without force it only runs when PMPL (the item
 * master) changed since the last run, so bill/stock updates don't trigger it.
 * Errors are only logged.
 */
function scheduleBrandAutoAssign({ delayMs = 60 * 1000, force = false } = {}) {
    if (_scheduled) return;
    _scheduled = setTimeout(async () => {
        _scheduled = null;
        try {
            let mtime = null;
            try { mtime = (await fs.stat(dbfPath('PMPL'))).mtimeMs; } catch (_) { /* run anyway */ }
            if (!force && mtime !== null && mtime === _lastPmplMtime) return;
            await runBrandAutoAssign();
            _lastPmplMtime = mtime;
        } catch (err) {
            console.error('[brand-auto] run failed:', err.message);
        }
    }, delayMs);
}

module.exports = {
    runBrandAutoAssign,
    scheduleBrandAutoAssign,
    getLastBrandAutoRun: () => _lastRun,
    isBrandAutoRunning: () => !!_running,
    // exported for tests / tuning
    resolveOffline,
    searchBrand,
    makeNameMatcher,
    baseTokens,
};
