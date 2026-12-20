/**
 * Activity tracking → POST /api/app/track (server/routes/app/tracking.js).
 *
 * Sends a page_view on every route change, a heartbeat every 20 s while the app is
 * visible (powers "live activity" in the admin App Orders page), and product
 * events from the product page. Posted as text/plain so no CORS preflight is needed.
 * Tracking never throws and never blocks the UI.
 */

const API_URL = import.meta.env.VITE_API_URL || 'http://localhost:8000/api/app';
const HEARTBEAT_MS = 20000;

type TrackEvent = {
    ev: 'page_view' | 'heartbeat' | 'product_open' | 'add_to_cart' | 'order_placed' | 'leave' | 'language';
    lang?: string;
    path?: string;
    title?: string;
    code?: string;
    pname?: string;
    ref?: string;
    campaign?: string;
    landing?: boolean;
    qty?: string;
};

const rid = () => Math.random().toString(36).slice(2, 10) + Date.now().toString(36);

const deviceId = (() => {
    try {
        let d = localStorage.getItem('app_device_id');
        if (!d) { d = rid(); localStorage.setItem('app_device_id', d); }
        return d;
    } catch { return rid(); }
})();

const sessionId = (() => {
    try {
        let s = sessionStorage.getItem('app_session_id');
        if (!s) { s = rid(); sessionStorage.setItem('app_session_id', s); }
        return s;
    } catch { return rid(); }
})();

// The ?phone= / ?utm_source= of the link the app was opened with (WhatsApp carousel "Order Now").
const entry = (() => {
    try {
        const q = new URLSearchParams(window.location.search);
        // carousel links: /product/CODE?phone=<retailer>&utm_source=wa_carousel
        const ref = (q.get('phone') || q.get('r') || '').replace(/\D/g, '').slice(-10);
        const campaign = q.get('c') || q.get('utm_source') || '';
        if (ref) sessionStorage.setItem('app_ref', ref);
        if (campaign) sessionStorage.setItem('app_campaign', campaign);
        return {
            path: window.location.pathname,
            ref: ref || sessionStorage.getItem('app_ref') || '',
            campaign: campaign || sessionStorage.getItem('app_campaign') || '',
        };
    } catch { return { path: '', ref: '', campaign: '' }; }
})();

// Language the retailer is using: what they picked, else Hindi (the app default).
const currentLang = () => {
    try {
        const chosen = localStorage.getItem('app_language_chosen') === '1';
        const l = localStorage.getItem('app_language');
        return chosen && (l === 'en' || l === 'hi') ? l : 'hi-default';
    } catch { return ''; }
};

let navCount = 0;      // distinct paths visited this load
let lastPath = '';
const recent = new Map<string, number>(); // de-dupe identical events (StrictMode, re-renders)

export function track(e: TrackEvent) {
    try {
        if (e.ev !== 'heartbeat' && e.ev !== 'leave') {
            const k = `${e.ev}|${e.path}|${e.code || ''}|${e.qty || ''}|${e.lang || ''}`;
            const now = Date.now();
            if (now - (recent.get(k) || 0) < 3000) return;
            recent.set(k, now);
        }
        const body = JSON.stringify({
            token: localStorage.getItem('app_token') || '',
            events: [{ lang: currentLang(), ...e, dev: deviceId, sid: sessionId, ref: e.ref ?? entry.ref, campaign: e.campaign ?? entry.campaign }],
        });
        const url = `${API_URL}/track`;
        if (e.ev === 'leave' && navigator.sendBeacon) {
            navigator.sendBeacon(url, new Blob([body], { type: 'text/plain' }));
            return;
        }
        fetch(url, { method: 'POST', body, headers: { 'Content-Type': 'text/plain' }, keepalive: true }).catch(() => {});
    } catch { /* never break the app */ }
}

/** Call on every route change. */
export function trackPage(path: string) {
    if (path !== lastPath) { navCount++; lastPath = path; }
    track({ ev: 'page_view', path, title: document.title });
}

/** True when this product page is the first page of the visit (opened from a link). */
export function isLandingProduct(path: string) {
    return navCount <= 1 && entry.path === path;
}

let started = false;
let currentPath = '';
export function setTrackedPath(p: string) { currentPath = p; }

/** Heartbeat + leave events; call once. */
export function startTracking() {
    if (started) return;
    started = true;
    setInterval(() => {
        if (document.visibilityState === 'visible') track({ ev: 'heartbeat', path: currentPath });
    }, HEARTBEAT_MS);
    document.addEventListener('visibilitychange', () => {
        if (document.visibilityState === 'hidden') track({ ev: 'leave', path: currentPath });
        else track({ ev: 'heartbeat', path: currentPath });
    });
}
