import { useCallback, useEffect, useState } from 'react';
import constants from '../../constants';

/**
 * App Orders → "Order Now taps" and "Live activity" views.
 * Data: server/routes/app/tracking.js (/api/app/admin/activity/*).
 */

interface LiveRow {
    key: string; party: string; name: string; phone: string;
    path?: string; code?: string; pname?: string; title?: string;
    lastSeen: number; firstSeen: number; online: boolean; idleSec: number;
    pages: number; lastAction?: string; ua?: string; lang?: string;
}
interface ClickEvent { ts: number; ev: string; code: string; pname: string; campaign?: string; landing?: boolean; qty?: string }
interface ClickRow {
    key: string; party: string; name: string; phone: string;
    taps: number; opens: number; carts: number; orders: number; lastAt: number; events: ClickEvent[]; lang?: string;
}
interface TimelineEvent { ts: number; ev: string; lang?: string; path: string; title?: string; code?: string; pname?: string; landing?: boolean; via?: string }

const authFetch = async (url: string) => {
    const res = await fetch(`${constants.baseURL}${url}`, {
        headers: { Authorization: `Bearer ${localStorage.getItem('token')}` },
    });
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    return res.json();
};

const fmtTime = (t: number) => new Date(t).toLocaleString('en-IN', { day: '2-digit', month: 'short', hour: '2-digit', minute: '2-digit' });
const ago = (sec: number) => sec < 60 ? `${sec}s ago` : sec < 3600 ? `${Math.round(sec / 60)} min ago` : `${Math.round(sec / 3600)} h ago`;

const PAGE_NAMES: [RegExp, string][] = [
    [/^\/product\//, 'Product page'],
    [/^\/cart/, 'Cart'],
    [/^\/orders?(\/|$)/, 'Orders'],
    [/^\/invoice\//, 'Invoice'],
    [/^\/profile/, 'Profile'],
    [/^\/search/, 'Search'],
    [/^\/login/, 'Login'],
    [/^\/change-password/, 'Change password'],
    [/^\/$/, 'Home'],
];
const pageName = (p?: string) => (p && PAGE_NAMES.find(([re]) => re.test(p))?.[1]) || p || '—';

const EV_LABEL: Record<string, string> = {
    product_open: 'Opened product', add_to_cart: 'Added to cart', order_placed: 'Placed order',
    page_view: 'Viewed', leave: 'Left app', language: 'Chose language',
};

const who = (r: { name: string; phone: string; party: string }) =>
    r.name || r.phone || r.party ? (
        <>
            <div className="font-semibold text-gray-800 dark:text-white/90 truncate">{r.name || r.phone}</div>
            <div className="text-xs text-gray-400">{[r.phone, r.party].filter(Boolean).join(' · ')}</div>
        </>
    ) : (
        <>
            <div className="font-semibold text-gray-500 italic">Unknown device</div>
            <div className="text-xs text-gray-400">Not logged in, opened without a tracked link</div>
        </>
    );

// Language the retailer opted for (hi-default = never picked, app shows Hindi).
const LangBadge = ({ lang }: { lang?: string }) => {
    if (!lang) return <span className="text-gray-300">—</span>;
    const hi = lang.startsWith('hi');
    return (
        <span className={`inline-block px-2 py-0.5 rounded-full text-xs font-semibold ${hi ? 'bg-orange-100 text-orange-700 dark:bg-orange-500/15 dark:text-orange-300' : 'bg-blue-100 text-blue-700 dark:bg-blue-500/15 dark:text-blue-300'}`}
            title={lang === 'hi-default' ? 'Never picked a language; app shows Hindi by default' : 'Picked by the retailer'}>
            {hi ? 'हिंदी' : 'English'}{lang === 'hi-default' && <span className="font-normal opacity-70"> (default)</span>}
        </span>
    );
};

const card = 'bg-white dark:bg-gray-800 rounded-xl shadow-sm border border-gray-200 dark:border-gray-700';

function Timeline({ k }: { k: string }) {
    const [rows, setRows] = useState<TimelineEvent[] | null>(null);
    useEffect(() => {
        authFetch(`/api/app/admin/activity/user?key=${encodeURIComponent(k)}&days=7`).then(setRows).catch(() => setRows([]));
    }, [k]);
    if (!rows) return <div className="text-xs text-gray-400 py-2">Loading…</div>;
    if (!rows.length) return <div className="text-xs text-gray-400 py-2">No history</div>;
    return (
        <div className="max-h-72 overflow-y-auto divide-y divide-gray-100 dark:divide-gray-700">
            {rows.map((e, i) => (
                <div key={i} className="flex gap-3 py-1.5 text-xs">
                    <span className="w-28 shrink-0 text-gray-400">{fmtTime(e.ts)}</span>
                    <span className="w-28 shrink-0 font-medium text-gray-600 dark:text-gray-300">{EV_LABEL[e.ev] || e.ev}</span>
                    <span className="text-gray-700 dark:text-gray-200 truncate">
                        {e.ev === 'language' ? <LangBadge lang={e.lang} /> : e.pname ? `${e.code} · ${e.pname}` : pageName(e.path)}
                        {e.landing && <span className="ml-2 text-emerald-600 font-semibold">via WhatsApp link</span>}
                    </span>
                </div>
            ))}
        </div>
    );
}

export function OrderNowClicks() {
    const [days, setDays] = useState(7);
    const [data, setData] = useState<{ totals: { people: number; identified: number; taps: number; opens: number }; rows: ClickRow[] } | null>(null);
    const [err, setErr] = useState('');
    const [open, setOpen] = useState<string | null>(null);

    const load = useCallback(() => {
        setErr('');
        authFetch(`/api/app/admin/activity/clicks?days=${days}`).then(setData).catch(e => setErr(String(e.message || e)));
    }, [days]);
    useEffect(() => { load(); }, [load]);

    return (
        <div className="space-y-4">
            <div className="flex flex-wrap items-center gap-2">
                {[1, 7, 30].map(d => (
                    <button key={d} onClick={() => setDays(d)}
                        className={`px-3 py-1.5 rounded-full text-xs font-semibold ${days === d ? 'bg-brand-500 text-white' : 'bg-white dark:bg-gray-800 border border-gray-200 dark:border-gray-700 text-gray-500'}`}>
                        {d === 1 ? 'Today' : `Last ${d} days`}
                    </button>
                ))}
                <button onClick={load} className="ml-auto text-xs font-semibold text-gray-500 hover:text-brand-500">↻ Refresh</button>
            </div>

            {data && (
                <div className="grid grid-cols-2 md:grid-cols-4 gap-3">
                    {[
                        ['Order Now taps', data.totals.taps],
                        ['Product page opens', data.totals.opens],
                        ['People', data.totals.people],
                        ['Identified', data.totals.identified],
                    ].map(([l, v]) => (
                        <div key={l} className={`${card} p-3`}>
                            <div className="text-xs text-gray-400">{l}</div>
                            <div className="text-xl font-bold text-gray-800 dark:text-white/90">{v}</div>
                        </div>
                    ))}
                </div>
            )}

            {err ? <div className="text-center py-10 text-red-500 text-sm">Could not load: {err}</div>
                : !data ? <div className="text-center py-10 text-gray-400">Loading…</div>
                : !data.rows.length ? <div className="text-center py-10 text-gray-400">No Order Now taps yet in this period</div>
                : data.rows.map(r => (
                    <div key={r.key} className={`${card} overflow-hidden`}>
                        <button onClick={() => setOpen(open === r.key ? null : r.key)} className="w-full flex items-center gap-4 p-4 text-left">
                            <div className="min-w-0 flex-1">{who(r)}</div>
                            <div className="hidden md:flex gap-4 text-xs text-gray-500 text-center">
                                <div><div className="font-bold text-gray-800 dark:text-white/90 text-base">{r.taps}</div>taps</div>
                                <div><div className="font-bold text-gray-800 dark:text-white/90 text-base">{r.opens}</div>opens</div>
                                <div><div className="font-bold text-gray-800 dark:text-white/90 text-base">{r.carts}</div>to cart</div>
                                <div><div className="font-bold text-gray-800 dark:text-white/90 text-base">{r.orders}</div>orders</div>
                                <div className="w-28"><div className="h-6 flex items-center justify-center"><LangBadge lang={r.lang} /></div>language</div>
                            </div>
                            <div className="md:hidden"><LangBadge lang={r.lang} /></div>
                            <div className="text-xs text-gray-400 w-28 text-right">{fmtTime(r.lastAt)}</div>
                        </button>
                        {open === r.key && (
                            <div className="border-t border-gray-100 dark:border-gray-700 px-4 py-2 divide-y divide-gray-100 dark:divide-gray-700">
                                {r.events.map((e, i) => (
                                    <div key={i} className="flex gap-3 py-1.5 text-xs">
                                        <span className="w-28 shrink-0 text-gray-400">{fmtTime(e.ts)}</span>
                                        <span className="w-28 shrink-0 font-medium text-gray-600 dark:text-gray-300">{EV_LABEL[e.ev] || e.ev}</span>
                                        <span className="text-gray-700 dark:text-gray-200 truncate">
                                            {e.code}{e.pname ? ` · ${e.pname}` : ''}{e.qty ? ` · ${e.qty}` : ''}
                                            {e.landing && <span className="ml-2 text-emerald-600 font-semibold">Order Now tap{e.campaign ? ` (${e.campaign})` : ''}</span>}
                                        </span>
                                    </div>
                                ))}
                            </div>
                        )}
                    </div>
                ))}
        </div>
    );
}

export function LiveActivity() {
    const [data, setData] = useState<{ online: number; rows: LiveRow[] } | null>(null);
    const [err, setErr] = useState('');
    const [open, setOpen] = useState<string | null>(null);

    const load = useCallback(() => {
        authFetch('/api/app/admin/activity/live').then(d => { setData(d); setErr(''); }).catch(e => setErr(String(e.message || e)));
    }, []);
    useEffect(() => {
        load();
        const t = setInterval(load, 10000);
        return () => clearInterval(t);
    }, [load]);

    return (
        <div className="space-y-3">
            <div className="flex items-center gap-2 text-sm">
                <span className="relative flex h-2.5 w-2.5">
                    <span className="animate-ping absolute inline-flex h-full w-full rounded-full bg-emerald-400 opacity-75" />
                    <span className="relative inline-flex rounded-full h-2.5 w-2.5 bg-emerald-500" />
                </span>
                <span className="font-semibold text-gray-700 dark:text-gray-200">{data ? `${data.online} online now` : '…'}</span>
                <span className="text-xs text-gray-400">· active in the last 30 min · refreshes every 10 s</span>
            </div>
            {err ? <div className="text-center py-10 text-red-500 text-sm">Could not load: {err}</div>
                : !data ? <div className="text-center py-10 text-gray-400">Loading…</div>
                : !data.rows.length ? <div className="text-center py-10 text-gray-400">Nobody in the app in the last 30 minutes</div>
                : data.rows.map(r => (
                    <div key={r.key} className={`${card} overflow-hidden`}>
                        <button onClick={() => setOpen(open === r.key ? null : r.key)} className="w-full flex items-center gap-4 p-4 text-left">
                            <span className={`h-2.5 w-2.5 rounded-full shrink-0 ${r.online ? 'bg-emerald-500' : 'bg-gray-300'}`} />
                            <div className="min-w-0 flex-1">{who(r)}</div>
                            <div className="min-w-0 flex-1">
                                <div className="text-sm font-medium text-gray-700 dark:text-gray-200 truncate">{pageName(r.path)}</div>
                                {r.pname && <div className="text-xs text-gray-400 truncate">{r.code} · {r.pname}</div>}
                            </div>
                            <div className="text-xs text-right w-24 shrink-0">
                                <div className={r.online ? 'text-emerald-600 font-semibold' : 'text-gray-400'}>{r.online ? 'Online' : ago(r.idleSec)}</div>
                                <div className="text-gray-400">{r.pages} pages</div>
                                <div className="mt-1"><LangBadge lang={r.lang} /></div>
                            </div>
                        </button>
                        {open === r.key && (
                            <div className="border-t border-gray-100 dark:border-gray-700 px-4 py-2"><Timeline k={r.key} /></div>
                        )}
                    </div>
                ))}
        </div>
    );
}
