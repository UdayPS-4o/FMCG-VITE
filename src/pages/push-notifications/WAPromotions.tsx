import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { toast } from 'react-toastify';
import { GripVertical, Loader2, Plus, RefreshCw, Save, Search, Send, Sparkles, Square, Trash2, Users, X } from 'lucide-react';
import constants from '../../constants';

/**
 * Notification Suite → WA Promotions.
 * Pick an approved WhatsApp carousel template, drag products onto its cards, choose the
 * audience (all / subgroups / retailers) and send through AOC.
 * Backend: server/routes/waPromotions.js + server/services/waCarousel.js.
 */

// nameHi / offerHi: Hindi typed by hand; otherwise Hindi is derived from the English text
interface CardText { name?: string; mrp?: string; rate?: string; offer?: string; nameHi?: string; offerHi?: string }
interface Template { key: string; label: string; template: string; cards: number; brands: string[]; brandPrefix: string; skus: string[]; greeting: string; overrides?: Record<string, CardText>; hindi?: boolean }
interface Product { code: string; name: string; brand: string; image: string; mrp: number; rate: number; stock: number; unit1?: string; unit2?: string; mult: number; offer: string; scheme: boolean; sendable: boolean; reason: string }
interface Subgroup { code: string; name: string; count: number }
interface Retailer { code: string; name: string; phone: string; place: string; subgroup: string }
interface Skipped { phone: string; name: string; reason: string; at: string }
interface JobResult { phone: string; name?: string; status: 'sent' | 'failed' | 'skipped'; reason?: string; messageId?: string; delivery?: string; deliveryError?: string }
interface Job {
    id: string; key: string; template: string; label: string; skus: string[]; test: boolean; by?: string;
    startedAt: string; finishedAt: string | null; total: number; sent: number; failed: number; skipped: number;
    state: 'running' | 'done' | 'stopped' | 'error'; error?: string; results?: JobResult[];
    delivery?: { sent: number; delivered: number; read: number; failed: number };
    audience?: { mode: string; subgroups?: string[]; users?: string[]; phone?: string };
}
type Mode = 'all' | 'subgroup' | 'user';

const API = `${constants.baseURL}/api/wa-promotions`;
const headers = () => ({ 'Content-Type': 'application/json', Authorization: `Bearer ${localStorage.getItem('token')}` });
async function call<T>(path: string, opts: RequestInit = {}): Promise<T> {
    const res = await fetch(`${API}${path}`, { ...opts, headers: headers() });
    let data: any = null;
    try { data = await res.json(); } catch { /* empty */ }
    if (!res.ok) throw new Error((data && data.error) || `HTTP ${res.status}`);
    return data as T;
}

const money = (n: number) => (Number.isInteger(n) ? String(n) : n.toFixed(2));
const clipTo = (s: string, n: number) => { s = String(s || '').replace(/\s+/g, ' ').trim(); return s.length > n ? s.slice(0, n - 1) + '…' : s; };
// Card caption approved in Meta: "Item: {{1}} | MRP Rs {{2}} | Rate Rs {{3}} | Offer: {{4}} | Tap Order Now" (rate is sent bold)
const FIXED_LEN = 'Item:  | MRP Rs  | Rate Rs  | Offer:  | Tap Order Now'.length;
const LIMITS = { name: 40, mrp: 12, rate: 12, offer: 40 } as const;
const cardValues = (p: Product, o: CardText = {}) => ({
    name: o.name || clipTo(p.name, 40),
    mrp: o.mrp || money(p.mrp),
    rate: o.rate || money(p.rate),
    offer: o.offer || clipTo(p.offer, 40),
});
const captionLength = (v: ReturnType<typeof cardValues>) => FIXED_LEN + v.name.length + v.mrp.length + v.rate.length + 2 + v.offer.length;
// Offer dropdown (English is what is stored, Hindi is shown/sent when the Hindi box is ticked)
const OFFERS: [string, string][] = [
    ['SPECIAL PRICE', 'स्पेशल प्राइस'],
    ['BEST DEAL', 'बेस्ट डील'],
    ['SUPER SAVER', 'सुपर सेवर'],
    ['LIMITED STOCK', 'सीमित स्टॉक'],
    ['MORE DISCOUNT', 'ज़्यादा छूट'],
    ['BUY NOW', 'अभी खरीदें'],
    ['BEST CHOICE', 'सबसे अच्छी पसंद'],
    ['SEASONAL SCHEME', 'सीज़नल स्कीम'],
    ['LOWEST RATE', 'सबसे कम रेट'],
    ['NEW ARRIVAL', 'नया माल'],
    ['TODAY ONLY', 'सिर्फ़ आज'],
    ['FAST SELLING', 'तेज़ बिकने वाला'],
];
const isHindi = (s: string) => /[\u0904-\u0939]/.test(s);
/** Hindi for the auto-made offers ("Scheme 5% on 12+ pcs + 28% off MRP") and the dropdown ones. */
const offerHindi = (en: string): string | undefined => {
    const preset = OFFERS.find(([e]) => e === en.trim().toUpperCase());
    if (preset) return preset[1];
    if (en === 'Best trade rate') return 'बेस्ट ट्रेड रेट';
    const parts = en.split(' + ').map(s => {
        let m = s.match(/^([\d.]+)% off MRP$/);
        if (m) return `MRP पर ${m[1]}% छूट`;
        m = s.match(/^Scheme ([\d.]+)%(?: on ([\d.]+)\+ pcs)?$/);
        return m ? `${m[2] ? `${m[2]}+ पीस पर ` : ''}${m[1]}% स्कीम` : '';
    });
    return parts.every(Boolean) ? parts.join(' + ') : undefined;
};
const enName = (p: Product, o: CardText) => (o.name || p.name).trim();
const enOffer = (p: Product, o: CardText) => (o.offer || p.offer).trim();
const inCompany = (p: Product, t?: Template) => !!t && ((t.brandPrefix && p.brand.startsWith(t.brandPrefix)) || t.brands.includes(p.brand));
const fmt = (iso?: string | null) => (iso ? new Date(iso).toLocaleString('en-IN', { day: '2-digit', month: 'short', hour: '2-digit', minute: '2-digit' }) : '');
const panel = 'bg-white dark:bg-gray-800 p-5 rounded-xl shadow-lg border border-gray-100 dark:border-gray-700';
const stepTitle = 'text-base font-bold text-gray-800 dark:text-gray-100 mb-3 flex items-center gap-2';
const stepNo = 'inline-flex items-center justify-center w-6 h-6 rounded-full bg-blue-600 text-white text-xs font-bold';
const inputCls = 'w-full p-2.5 bg-white dark:bg-gray-800 border border-gray-300 dark:border-gray-600 dark:text-white rounded-lg text-sm focus:ring-blue-500 focus:border-blue-500';

// ── Card (WhatsApp-like) ─────────────────────────────────────────────────────
const CardFace: React.FC<{ p: Product; compact?: boolean; o?: CardText }> = ({ p, compact, o }) => {
    const v = cardValues(p, o);
    return (
    <>
        <div className={`${compact ? 'h-24' : 'h-32'} bg-white flex items-center justify-center overflow-hidden`}>
            {p.image ? <img src={p.image} alt="" className="max-h-full max-w-full object-contain" draggable={false} /> : <span className="text-xs text-gray-400">No image</span>}
        </div>
        <div className="p-2 text-[11px] leading-snug text-gray-700 dark:text-gray-200 space-y-0.5">
            <div className="font-semibold line-clamp-2">{compact ? p.name : v.name}</div>
            <div>MRP ₹{compact ? money(p.mrp) : v.mrp} · Rate <b>₹{compact ? money(p.rate) : v.rate}</b></div>
            {!compact && <div className="text-emerald-600 dark:text-emerald-400 line-clamp-2">{v.offer}</div>}
        </div>
    </>
    );
};

// Edit the four template values of one card (fixed words are part of the approved template).
// `shown` is the text that will be sent (Hindi when ticked); `o` is what has been edited.
const CardEditor: React.FC<{ p: Product; o: CardText; shown: CardText; hindi: boolean; onChange: (o: CardText) => void }> = ({ p, o, shown, hindi, onChange }) => {
    const v = cardValues(p, shown);
    const len = captionLength(v);
    const edited = Object.values(o).some(Boolean);
    const field = (k: keyof CardText, label: string, ph: string) => (
        <label className="block">
            <span className="text-[10px] font-semibold text-gray-400">{label}</span>
            <input
                value={o[k] ?? ''}
                placeholder={ph}
                maxLength={LIMITS[k]}
                inputMode={k === 'mrp' || k === 'rate' ? 'decimal' : undefined}
                onChange={e => onChange({ ...o, [k]: e.target.value.replace(/[\r\n\t]/g, ' ') })}
                className={`w-full px-1.5 py-1 text-[11px] rounded border bg-white dark:bg-gray-800 dark:text-white ${o[k] ? 'border-blue-400' : 'border-gray-200 dark:border-gray-600'}`}
            />
        </label>
    );
    // Item / Offer: in Hindi mode Hindi typed here is kept as is, English typed here is converted on leaving the box
    const textField = (k: 'name' | 'offer', label: string, ph: string) => {
        const kHi = k === 'name' ? 'nameHi' as const : 'offerHi' as const;
        const value = !hindi ? o[k] ?? '' : o[kHi] ?? (o[k] ? shown[k] ?? '' : '');
        return (
            <label className="block">
                <span className="text-[10px] font-semibold text-gray-400">{label}</span>
                <input
                    value={value}
                    placeholder={hindi ? v[k] : ph}
                    maxLength={LIMITS[k]}
                    onChange={e => {
                        const t = e.target.value.replace(/[\r\n\t]/g, ' ');
                        onChange(hindi ? { ...o, [kHi]: t } : { ...o, [k]: t, [kHi]: undefined });
                    }}
                    onBlur={() => {
                        const t = o[kHi];
                        if (!hindi || t === undefined || isHindi(t)) return;
                        onChange({ ...o, [k]: t.trim(), [kHi]: undefined });
                    }}
                    className={`w-full px-1.5 py-1 text-[11px] rounded border bg-white dark:bg-gray-800 dark:text-white ${value ? 'border-blue-400' : 'border-gray-200 dark:border-gray-600'}`}
                />
            </label>
        );
    };
    const preset = OFFERS.find(([e]) => e === (o.offer || '').trim().toUpperCase());
    const offerChoice = o.offerHi ? 'own' : !o.offer ? '' : preset ? preset[0] : 'own';
    return (
        <div className="border-t border-gray-200 dark:border-gray-700 p-2 space-y-1 bg-white/60 dark:bg-gray-800/40">
            {textField('name', 'Item', clipTo(p.name, 40))}
            <div className="grid grid-cols-2 gap-1">
                {field('mrp', 'MRP Rs', money(p.mrp))}
                {field('rate', 'Rate Rs', money(p.rate))}
            </div>
            {textField('offer', 'Offer', clipTo(p.offer, 40))}
            <select
                aria-label="Choose an offer"
                value={offerChoice}
                onChange={e => onChange({ ...o, offer: e.target.value, offerHi: undefined })}
                className="w-full px-1 py-1 text-[11px] rounded border border-gray-200 dark:border-gray-600 bg-white dark:bg-gray-800 dark:text-white"
            >
                <option value="">Auto: {hindi ? offerHindi(p.offer) || p.offer : p.offer}</option>
                {offerChoice === 'own' && <option value="own" disabled>Own text</option>}
                {OFFERS.map(([en, hi]) => <option key={en} value={en}>{hindi ? `${hi} (${en})` : en}</option>)}
            </select>
            <div className="flex items-center justify-between pt-0.5">
                <span className={`text-[10px] ${len > 160 ? 'text-red-600 font-semibold' : 'text-gray-400'}`}>{len}/160</span>
                {edited && <button onClick={() => onChange({})} className="text-[10px] text-blue-600 hover:underline">Reset text</button>}
            </div>
        </div>
    );
};

const WAPromotions: React.FC = () => {
    const [templates, setTemplates] = useState<Template[]>([]);
    const [excludePhones, setExcludePhones] = useState<string[]>([]);
    const [products, setProducts] = useState<Product[]>([]);
    const [subgroups, setSubgroups] = useState<Subgroup[]>([]);
    const [retailers, setRetailers] = useState<Retailer[]>([]);
    const [loading, setLoading] = useState(true);

    const [tKey, setTKey] = useState('');
    const tpl = templates.find(t => t.key === tKey);
    const [slots, setSlots] = useState<(string | null)[]>([]);
    const [dirty, setDirty] = useState(false);
    const [overrides, setOverrides] = useState<Record<string, CardText>>({});
    const [editing, setEditing] = useState(true);
    const [hindi, setHindi] = useState(false);
    const [hiDict, setHiDict] = useState<Record<string, string>>({});   // english → hindi from the server
    const [hiFailed, setHiFailed] = useState<string[]>([]);
    const hiInFlight = useRef(new Set<string>());

    const [q, setQ] = useState('');
    const [brandOnly, setBrandOnly] = useState(true);
    const [showUnsendable, setShowUnsendable] = useState(false);
    const [dragOverSlot, setDragOverSlot] = useState<number | null>(null);

    const [mode, setMode] = useState<Mode>('all');
    const [pickedSubgroups, setPickedSubgroups] = useState<string[]>([]);
    const [pickedUsers, setPickedUsers] = useState<string[]>([]);
    const [sgSearch, setSgSearch] = useState('');
    const [userSearch, setUserSearch] = useState('');
    const [audienceCount, setAudienceCount] = useState<number | null>(null);
    const [skippedCount, setSkippedCount] = useState(0);
    const [skipped, setSkipped] = useState<Skipped[]>([]);
    const [skippedOpen, setSkippedOpen] = useState(false);

    const [testPhone, setTestPhone] = useState('');
    const [force, setForce] = useState(false);
    const [busy, setBusy] = useState(false);
    const [job, setJob] = useState<Job | null>(null);
    const [jobs, setJobs] = useState<Job[]>([]);
    const [confirmOpen, setConfirmOpen] = useState(false);
    const [addOpen, setAddOpen] = useState(false);
    const [newTpl, setNewTpl] = useState({ label: '', template: '', cards: 10 });

    const byCode = useMemo(() => new Map(products.map(p => [p.code, p])), [products]);

    // ── load ─────────────────────────────────────────────────────────────────
    const loadTemplates = useCallback(async () => {
        const d = await call<{ templates: Template[]; excludePhones: string[] }>('/templates');
        setTemplates(d.templates);
        setExcludePhones(d.excludePhones || []);
        return d.templates;
    }, []);
    const loadJobs = useCallback(() => call<Job[]>('/jobs').then(setJobs).catch(() => {}), []);

    const loadSkipped = useCallback(() => call<Skipped[]>('/skipped').then(setSkipped).catch(() => {}), []);
    const allowAgain = async (phones: string[]) => {
        try {
            await call('/skipped/allow', { method: 'POST', body: JSON.stringify({ phones }) });
            await loadSkipped();
        } catch (e) { toast.error((e as Error).message); }
    };

    useEffect(() => {
        (async () => {
            try {
                const [ts, ps, aud] = await Promise.all([
                    loadTemplates(),
                    call<Product[]>('/products'),
                    call<{ subgroups: Subgroup[]; users: Retailer[] }>('/audience'),
                ]);
                setProducts(ps);
                setSubgroups(aud.subgroups);
                setRetailers(aud.users);
                if (ts.length) selectTemplate(ts[0]);
            } catch (e: any) {
                toast.error(`Could not load WA promotions: ${e.message}`);
            } finally {
                setLoading(false);
            }
        })();
        loadJobs();
        loadSkipped();
        // eslint-disable-next-line react-hooks/exhaustive-deps
    }, []);

    const selectTemplate = (t: Template) => {
        setTKey(t.key);
        const s: (string | null)[] = Array.from({ length: t.cards }, (_, i) => t.skus[i] || null);
        setSlots(s);
        setOverrides(t.overrides || {});
        setHindi(!!t.hindi);
        setHiFailed([]);
        setDirty(false);
        setBrandOnly(t.brands.length > 0 || !!t.brandPrefix);
    };

    // ── slots ────────────────────────────────────────────────────────────────
    const placeAt = (i: number, code: string) => {
        setSlots(prev => {
            const next = [...prev];
            const from = next.indexOf(code);
            if (from >= 0) next[from] = next[i];   // already on a card → swap
            next[i] = code;
            return next;
        });
        setDirty(true);
    };
    const addToFirstEmpty = (code: string) => {
        if (slots.includes(code)) { toast.info('Already on a card'); return; }
        const i = slots.indexOf(null);
        if (i < 0) { toast.info(`All ${slots.length} cards are full — remove one first or drop onto a card to replace it`); return; }
        placeAt(i, code);
    };
    const removeAt = (i: number) => { setSlots(prev => prev.map((c, j) => (j === i ? null : c))); setDirty(true); };

    const onDragStart = (e: React.DragEvent, code: string) => {
        e.dataTransfer.setData('text/plain', code);
        e.dataTransfer.effectAllowed = 'copyMove';
    };
    const onDrop = (e: React.DragEvent, i: number) => {
        e.preventDefault();
        setDragOverSlot(null);
        const code = e.dataTransfer.getData('text/plain');
        const p = byCode.get(code);
        if (!p) return;
        if (!p.sendable) { toast.warn(`${code}: ${p.reason}`); return; }
        placeAt(i, code);
    };

    const autoFill = async () => {
        if (!tpl) return;
        try {
            const { skus } = await call<{ skus: string[] }>(`/templates/${tpl.key}/suggest`);
            setSlots(prev => {
                const next = [...prev];
                const pool = skus.filter(c => !next.includes(c));
                for (let i = 0; i < next.length; i++) if (!next[i] && pool.length) next[i] = pool.shift()!;
                return next;
            });
            setDirty(true);
        } catch (e: any) { toast.error(e.message); }
    };
    // Edited text only for products currently on a card, empty fields dropped
    const cardOverrides = () => {
        const out: Record<string, CardText> = {};
        for (const c of slots) {
            if (!c || !overrides[c]) continue;
            const o = Object.fromEntries(Object.entries(overrides[c]).map(([k, v]) => [k, String(v || '').trim()]).filter(([, v]) => v)) as CardText;
            if (Object.keys(o).length) out[c] = o;
        }
        return out;
    };
    const setCardText = (code: string, o: CardText) => { setOverrides(prev => ({ ...prev, [code]: o })); setDirty(true); };
    const saveDefault = async () => {
        if (!tpl) return;
        try {
            await call(`/templates/${tpl.key}`, { method: 'PUT', body: JSON.stringify({ skus: slots.filter(Boolean), overrides: cardOverrides(), hindi }) });
            await loadTemplates();
            setDirty(false);
            toast.success(`Saved as the default cards for ${tpl.label}`);
        } catch (e: any) { toast.error(e.message); }
    };
    const addTemplate = async () => {
        try {
            const t = await call<Template>('/templates', { method: 'POST', body: JSON.stringify({ ...newTpl, key: newTpl.template }) });
            await loadTemplates();
            selectTemplate(t);
            setAddOpen(false);
            setNewTpl({ label: '', template: '', cards: 10 });
            toast.success('Template added');
        } catch (e: any) { toast.error(e.message); }
    };

    // ── Hindi ────────────────────────────────────────────────────────────────
    const toHi = (en: string) => (isHindi(en) ? en : offerHindi(en) || hiDict[en]);
    /** Card text as it will be sent. */
    const shownText = (p: Product): CardText => {
        const o = overrides[p.code] || {};
        if (!hindi) return o;
        return { mrp: o.mrp, rate: o.rate, name: o.nameHi || toHi(enName(p, o)) || o.name, offer: o.offerHi || toHi(enOffer(p, o)) || o.offer };
    };
    const slotProducts = slots.map(c => (c ? byCode.get(c) : undefined)).filter((p): p is Product => !!p);
    const notHindi = !hindi ? [] : [...new Set(slotProducts.flatMap(p => {
        const o = overrides[p.code] || {};
        return [o.nameHi ? '' : enName(p, o), o.offerHi ? '' : enOffer(p, o)];
    }).filter(t => t && !toHi(t)))];
    const hiPending = notHindi.filter(t => !hiFailed.includes(t));
    const hiStuck = notHindi.filter(t => hiFailed.includes(t));
    const hiPendingKey = hiPending.join('\n');
    useEffect(() => {
        const texts = hiPendingKey.split('\n').filter(t => t && !hiInFlight.current.has(t));
        if (!texts.length) return;
        texts.forEach(t => hiInFlight.current.add(t));
        call<{ hindi: Record<string, string> }>('/hindi', { method: 'POST', body: JSON.stringify({ texts }) })
            .then(d => {
                setHiDict(prev => ({ ...prev, ...d.hindi }));
                setHiFailed(prev => [...prev, ...texts.filter(t => !d.hindi[t])]);
            })
            .catch(e => { toast.error(`Hindi: ${e.message}`); setHiFailed(prev => [...prev, ...texts]); })
            .finally(() => texts.forEach(t => hiInFlight.current.delete(t)));
    }, [hiPendingKey]);
    /** Overrides for sending: with Hindi on, the Hindi text goes in as the card's name / offer. */
    const sendOverrides = () => (hindi
        ? Object.fromEntries(slotProducts.map(p => [p.code, Object.fromEntries(Object.entries(shownText(p)).filter(([, v]) => v))]))
        : cardOverrides());

    // ── product list ─────────────────────────────────────────────────────────
    const visibleProducts = useMemo(() => {
        const s = q.trim().toLowerCase();
        return products
            .filter(p => showUnsendable || p.sendable)
            .filter(p => !brandOnly || !tpl || inCompany(p, tpl))
            .filter(p => !s || p.code.toLowerCase().includes(s) || p.name.toLowerCase().includes(s) || p.brand.toLowerCase().includes(s))
            .sort((a, b) => (Number(b.sendable) - Number(a.sendable)) || (Number(b.scheme) - Number(a.scheme)) || b.stock * b.rate - a.stock * a.rate)
            .slice(0, 300);
    }, [products, q, brandOnly, showUnsendable, tpl]);

    // ── audience ─────────────────────────────────────────────────────────────
    const audience = useMemo(() => ({ mode, subgroups: pickedSubgroups, users: pickedUsers }), [mode, pickedSubgroups, pickedUsers]);
    useEffect(() => {
        setAudienceCount(null);
        const t = setTimeout(() => {
            call<{ count: number; skipped: number }>('/audience/count', { method: 'POST', body: JSON.stringify(audience) })
                .then(d => { setAudienceCount(d.count); setSkippedCount(d.skipped || 0); }).catch(() => setAudienceCount(null));
        }, 250);
        return () => clearTimeout(t);
    }, [audience, skipped]);

    const toggle = (list: string[], v: string, set: (x: string[]) => void) => set(list.includes(v) ? list.filter(x => x !== v) : [...list, v]);
    const sgFiltered = subgroups.filter(s => !sgSearch || `${s.code} ${s.name}`.toLowerCase().includes(sgSearch.toLowerCase()));
    const userMatches = useMemo(() => {
        const s = userSearch.trim().toLowerCase();
        if (!s) return [];
        return retailers.filter(r => `${r.code} ${r.name} ${r.phone} ${r.place}`.toLowerCase().includes(s)).slice(0, 50);
    }, [userSearch, retailers]);
    const retailerByCode = useMemo(() => new Map(retailers.map(r => [r.code, r])), [retailers]);

    // ── send ─────────────────────────────────────────────────────────────────
    const filled = slots.filter(Boolean).length;
    const tooLong = slots.filter((c): c is string => !!c && !!byCode.get(c) && captionLength(cardValues(byCode.get(c)!, shownText(byCode.get(c)!))) > 160);
    const ready = !!tpl && filled === tpl.cards && tooLong.length === 0 && hiPending.length === 0;

    const pollRef = useRef<ReturnType<typeof setTimeout> | null>(null);
    const poll = useCallback((id: string, until = Date.now() + 3 * 60 * 1000) => {
        if (pollRef.current) clearTimeout(pollRef.current);
        call<Job>(`/jobs/${id}`).then(j => {
            setJob(j);
            if (j.state === 'running' || Date.now() < until) {
                pollRef.current = setTimeout(() => poll(id, until), j.state === 'running' ? 2000 : 8000);
            } else { loadJobs(); loadSkipped(); }
        }).catch(() => {});
    }, [loadJobs, loadSkipped]);
    useEffect(() => () => { if (pollRef.current) clearTimeout(pollRef.current); }, []);

    const send = async (test: boolean) => {
        if (!tpl || !ready) return;
        setBusy(true);
        setConfirmOpen(false);
        try {
            const j = await call<Job>('/send', {
                method: 'POST',
                body: JSON.stringify({ key: tpl.key, skus: slots, overrides: sendOverrides(), audience, testPhone: test ? testPhone : undefined, force }),
            });
            setJob(j);
            toast.success(test ? `Test sending to ${testPhone}` : `Sending to ${j.total} retailers`);
            poll(j.id);
            loadJobs();
        } catch (e: any) {
            toast.error(e.message);
        } finally {
            setBusy(false);
        }
    };
    const stop = async () => {
        if (!job) return;
        try { await call(`/jobs/${job.id}/stop`, { method: 'POST' }); toast.info('Stopping after the current message'); } catch (e: any) { toast.error(e.message); }
    };

    if (loading) return <div className="flex items-center justify-center py-24 text-gray-400"><Loader2 className="animate-spin mr-2" size={18} /> Loading templates, products and retailers…</div>;

    const audienceLabel = mode === 'all' ? 'all retailers'
        : mode === 'subgroup' ? `${pickedSubgroups.length} subgroup${pickedSubgroups.length === 1 ? '' : 's'}`
        : `${pickedUsers.length} selected retailer${pickedUsers.length === 1 ? '' : 's'}`;

    return (
        <div className="space-y-6">
            {/* 1. TEMPLATE */}
            <div className={panel}>
                <div className={stepTitle}><span className={stepNo}>1</span> Choose template</div>
                <div className="flex flex-wrap gap-2">
                    {templates.map(t => (
                        <button key={t.key} onClick={() => selectTemplate(t)}
                            className={`text-left px-4 py-2.5 rounded-xl border transition-all ${t.key === tKey
                                ? 'border-blue-500 bg-blue-50 dark:bg-blue-500/10 ring-2 ring-blue-500/30'
                                : 'border-gray-200 dark:border-gray-700 hover:border-blue-300'}`}>
                            <div className="text-sm font-semibold text-gray-800 dark:text-gray-100">{t.label}</div>
                            <div className="text-[11px] text-gray-400">{t.template} · {t.cards} cards</div>
                        </button>
                    ))}
                    <button onClick={() => setAddOpen(v => !v)} className="px-4 py-2.5 rounded-xl border border-dashed border-gray-300 dark:border-gray-600 text-sm text-gray-500 hover:text-blue-600 hover:border-blue-400 flex items-center gap-1">
                        <Plus size={14} /> Add template
                    </button>
                </div>
                {addOpen && (
                    <div className="mt-4 p-4 rounded-lg bg-gray-50 dark:bg-gray-900/40 border border-gray-200 dark:border-gray-700 grid grid-cols-1 md:grid-cols-4 gap-3 items-end">
                        <div><label className="block text-xs font-semibold text-gray-500 mb-1">Template name in CXBot</label>
                            <input className={inputCls} placeholder="e.g. diwali_offers_carousel" value={newTpl.template} onChange={e => setNewTpl({ ...newTpl, template: e.target.value })} /></div>
                        <div><label className="block text-xs font-semibold text-gray-500 mb-1">Label</label>
                            <input className={inputCls} placeholder="e.g. Diwali offers" value={newTpl.label} onChange={e => setNewTpl({ ...newTpl, label: e.target.value })} /></div>
                        <div><label className="block text-xs font-semibold text-gray-500 mb-1">Cards (as approved by Meta)</label>
                            <input type="number" min={2} max={10} className={inputCls} value={newTpl.cards} onChange={e => setNewTpl({ ...newTpl, cards: Number(e.target.value) })} /></div>
                        <button onClick={addTemplate} className="h-[42px] bg-blue-600 hover:bg-blue-700 text-white rounded-lg text-sm font-semibold">Add</button>
                        <p className="md:col-span-4 text-xs text-gray-400">The template must already be approved in CXBot with the same caption format as the others: Item {'{{1}}'} | MRP {'{{2}}'} | Rate {'{{3}}'} | Offer {'{{4}}'}, and an "Order Now" button to app.ekta-enterprises.com/product/{'{{1}}'}.</p>
                    </div>
                )}
            </div>

            {/* 2. CARDS */}
            {tpl && (
                <div className={panel}>
                    <div className="flex flex-wrap items-center gap-2 mb-3">
                        <div className={`${stepTitle} mb-0`}><span className={stepNo}>2</span> Drag products onto the {tpl.cards} cards</div>
                        <span className={`ml-2 text-xs font-semibold px-2 py-0.5 rounded-full ${ready ? 'bg-emerald-100 text-emerald-700' : 'bg-amber-100 text-amber-700'}`}>{filled}/{tpl.cards} filled</span>
                        <div className="ml-auto flex flex-wrap gap-2">
                            <label className="flex items-center gap-1.5 px-2 text-xs text-gray-600 dark:text-gray-300"><input type="checkbox" checked={editing} onChange={e => setEditing(e.target.checked)} /> Edit card text</label>
                            <label className="flex items-center gap-1.5 px-2 text-xs text-gray-600 dark:text-gray-300" title="Show and send Item and Offer in Hindi"><input type="checkbox" checked={hindi} onChange={e => { setHindi(e.target.checked); setHiFailed([]); setDirty(true); }} /> हिंदी (Hindi){hiPending.length > 0 && <Loader2 size={12} className="animate-spin" />}</label>
                            <button onClick={autoFill} className="px-3 py-1.5 rounded-lg text-xs font-semibold border border-gray-200 dark:border-gray-700 text-gray-600 dark:text-gray-300 hover:text-blue-600 flex items-center gap-1"><Sparkles size={13} /> Auto-fill empty</button>
                            <button onClick={() => { setSlots(slots.map(() => null)); setDirty(true); }} className="px-3 py-1.5 rounded-lg text-xs font-semibold border border-gray-200 dark:border-gray-700 text-gray-600 dark:text-gray-300 hover:text-red-600 flex items-center gap-1"><Trash2 size={13} /> Clear</button>
                            <button onClick={() => selectTemplate(tpl)} disabled={!dirty} className="px-3 py-1.5 rounded-lg text-xs font-semibold border border-gray-200 dark:border-gray-700 text-gray-600 dark:text-gray-300 disabled:opacity-40 flex items-center gap-1"><RefreshCw size={13} /> Reset to saved</button>
                            <button onClick={saveDefault} disabled={!dirty} className="px-3 py-1.5 rounded-lg text-xs font-semibold bg-blue-600 text-white disabled:opacity-40 flex items-center gap-1"><Save size={13} /> Save as default</button>
                        </div>
                    </div>

                    {hiStuck.length > 0 && (
                        <div className="mb-3 text-xs text-amber-700 bg-amber-50 rounded-lg px-3 py-2">
                            Still in English: {hiStuck.join(', ')}. Type the Hindi on the card, or <button onClick={() => setHiFailed([])} className="underline font-semibold">try again</button>.
                        </div>
                    )}

                    {/* slots */}
                    <div className="flex gap-3 overflow-x-auto pb-3">
                        {slots.map((code, i) => {
                            const p = code ? byCode.get(code) : undefined;
                            const bad = p && !p.sendable;
                            return (
                                <div key={i}
                                    onDragOver={e => { e.preventDefault(); setDragOverSlot(i); }}
                                    onDragLeave={() => setDragOverSlot(s => (s === i ? null : s))}
                                    onDrop={e => onDrop(e, i)}
                                    className={`relative shrink-0 w-48 rounded-xl border-2 overflow-hidden transition-all ${dragOverSlot === i ? 'border-blue-500 scale-[1.03] shadow-lg'
                                        : bad ? 'border-red-400' : p ? 'border-gray-200 dark:border-gray-700' : 'border-dashed border-gray-300 dark:border-gray-600'} bg-gray-50 dark:bg-gray-900/40`}>
                                    <div className="absolute top-1 left-1 z-10 text-[10px] font-bold bg-black/60 text-white rounded px-1.5">{i + 1}</div>
                                    {p ? (
                                        <div draggable onDragStart={e => onDragStart(e, p.code)} className="cursor-grab active:cursor-grabbing">
                                            <button onClick={() => removeAt(i)} className="absolute top-1 right-1 z-10 bg-white/90 dark:bg-gray-800 rounded-full p-0.5 text-gray-500 hover:text-red-600" aria-label="Remove card"><X size={14} /></button>
                                            <CardFace p={p} o={shownText(p)} />
                                            <div className="px-2 pb-2 text-[10px] text-gray-400">{p.code}{bad && <span className="text-red-500 font-semibold"> · {p.reason}</span>}{overrides[p.code] && Object.values(overrides[p.code]).some(Boolean) && <span className="text-blue-600 font-semibold"> · edited</span>}</div>
                                        </div>
                                    ) : null}
                                    {p && editing && <CardEditor p={p} o={overrides[p.code] || {}} shown={shownText(p)} hindi={hindi} onChange={o => setCardText(p.code, o)} />}
                                    {p ? null : code ? (
                                        <div className="h-52 flex flex-col items-center justify-center text-xs text-red-500 p-2 text-center">{code}<br />not in product list
                                            <button onClick={() => removeAt(i)} className="mt-2 underline">remove</button></div>
                                    ) : (
                                        <div className="h-52 flex flex-col items-center justify-center text-xs text-gray-400 p-3 text-center">
                                            <Plus size={20} className="mb-1" />Drop a product here
                                        </div>
                                    )}
                                </div>
                            );
                        })}
                    </div>

                    {/* product browser */}
                    <div className="mt-4 border-t border-gray-100 dark:border-gray-700 pt-4">
                        <div className="flex flex-wrap items-center gap-3 mb-3">
                            <div className="relative flex-1 min-w-[220px]">
                                <Search size={15} className="absolute left-3 top-1/2 -translate-y-1/2 text-gray-400" />
                                <input className={`${inputCls} pl-9`} placeholder="Search product name, code or brand…" value={q} onChange={e => setQ(e.target.value)} />
                            </div>
                            {(tpl.brands.length > 0 || tpl.brandPrefix) && (
                                <label className="flex items-center gap-2 text-xs text-gray-600 dark:text-gray-300">
                                    <input type="checkbox" checked={brandOnly} onChange={e => setBrandOnly(e.target.checked)} /> Only {tpl.label} brands
                                </label>
                            )}
                            <label className="flex items-center gap-2 text-xs text-gray-600 dark:text-gray-300">
                                <input type="checkbox" checked={showUnsendable} onChange={e => setShowUnsendable(e.target.checked)} /> Show items without image / stock
                            </label>
                            <span className="text-xs text-gray-400">{visibleProducts.length}{visibleProducts.length === 300 ? '+' : ''} items · drag onto a card, or tap +</span>
                        </div>
                        <div className="grid grid-cols-2 sm:grid-cols-3 md:grid-cols-4 lg:grid-cols-6 xl:grid-cols-8 gap-2 max-h-[420px] overflow-y-auto pr-1">
                            {visibleProducts.map(p => {
                                const used = slots.includes(p.code);
                                return (
                                    <div key={p.code}
                                        draggable={p.sendable}
                                        onDragStart={e => onDragStart(e, p.code)}
                                        className={`relative rounded-lg border overflow-hidden bg-gray-50 dark:bg-gray-900/40 ${p.sendable ? 'cursor-grab active:cursor-grabbing hover:border-blue-400' : 'opacity-50'} ${used ? 'border-emerald-400 ring-1 ring-emerald-400' : 'border-gray-200 dark:border-gray-700'}`}
                                        title={p.sendable ? `${p.code} · stock ${p.stock}` : `${p.code}: ${p.reason}`}>
                                        <GripVertical size={12} className="absolute top-1 left-1 text-gray-400" />
                                        {p.sendable && !used && (
                                            <button onClick={() => addToFirstEmpty(p.code)} className="absolute top-1 right-1 z-10 bg-blue-600 text-white rounded-full p-0.5 hover:bg-blue-700" aria-label={`Add ${p.code}`}><Plus size={12} /></button>
                                        )}
                                        {used && <span className="absolute top-1 right-1 z-10 text-[10px] font-bold bg-emerald-500 text-white rounded px-1">#{slots.indexOf(p.code) + 1}</span>}
                                        <CardFace p={p} compact />
                                        <div className="px-2 pb-1.5 text-[10px] text-gray-400 truncate">{p.code} · {p.brand}{!p.sendable && <span className="text-red-500"> · {p.reason}</span>}</div>
                                    </div>
                                );
                            })}
                        </div>
                    </div>
                </div>
            )}

            {/* 3. AUDIENCE */}
            <div className={panel}>
                <div className={stepTitle}><span className={stepNo}>3</span> Select target audience</div>
                <div className="flex flex-wrap gap-5 mb-4">
                    {([['all', 'All'], ['subgroup', 'Subgroup'], ['user', 'User']] as const).map(([m, l]) => (
                        <label key={m} className="flex items-center gap-2 text-sm text-gray-700 dark:text-gray-200 cursor-pointer">
                            <input type="radio" name="wa-mode" checked={mode === m} onChange={() => setMode(m)} /> {l}
                        </label>
                    ))}
                </div>

                {mode === 'subgroup' && (
                    <div className="mb-4">
                        <input className={`${inputCls} mb-2`} placeholder="Search subgroup…" value={sgSearch} onChange={e => setSgSearch(e.target.value)} />
                        <div className="flex gap-2 mb-2 text-xs">
                            <button onClick={() => setPickedSubgroups(Array.from(new Set([...pickedSubgroups, ...sgFiltered.map(s => s.code)])))} className="text-blue-600 font-semibold">Select shown</button>
                            <button onClick={() => setPickedSubgroups([])} className="text-gray-500">Clear</button>
                        </div>
                        <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-1.5 max-h-64 overflow-y-auto">
                            {sgFiltered.map(s => (
                                <label key={s.code} className={`flex items-center gap-2 px-3 py-2 rounded-lg border text-sm cursor-pointer ${pickedSubgroups.includes(s.code) ? 'border-blue-500 bg-blue-50 dark:bg-blue-500/10' : 'border-gray-200 dark:border-gray-700'}`}>
                                    <input type="checkbox" checked={pickedSubgroups.includes(s.code)} onChange={() => toggle(pickedSubgroups, s.code, setPickedSubgroups)} />
                                    <span className="font-mono text-xs text-gray-400">{s.code}</span>
                                    <span className="flex-1 truncate text-gray-700 dark:text-gray-200">{s.name}</span>
                                    <span className="text-xs text-gray-400">{s.count}</span>
                                </label>
                            ))}
                        </div>
                    </div>
                )}

                {mode === 'user' && (
                    <div className="mb-4">
                        {pickedUsers.length > 0 && (
                            <div className="flex flex-wrap gap-1.5 mb-2">
                                {pickedUsers.map(c => {
                                    const r = retailerByCode.get(c);
                                    return (
                                        <span key={c} className="inline-flex items-center gap-1 pl-2.5 pr-1 py-1 rounded-full bg-blue-100 dark:bg-blue-500/15 text-blue-800 dark:text-blue-200 text-xs">
                                            {r ? r.name : c}
                                            <button onClick={() => toggle(pickedUsers, c, setPickedUsers)} aria-label="Remove" className="hover:text-red-600"><X size={12} /></button>
                                        </span>
                                    );
                                })}
                                <button onClick={() => setPickedUsers([])} className="text-xs text-gray-500 ml-1">Clear all</button>
                            </div>
                        )}
                        <input className={inputCls} placeholder="Search retailer by name, code, phone or place…" value={userSearch} onChange={e => setUserSearch(e.target.value)} />
                        {userMatches.length > 0 && (
                            <div className="mt-1 max-h-64 overflow-y-auto border border-gray-200 dark:border-gray-700 rounded-lg divide-y divide-gray-100 dark:divide-gray-700">
                                {userMatches.map(r => (
                                    <label key={r.code} className="flex items-center gap-3 px-3 py-2 text-sm cursor-pointer hover:bg-gray-50 dark:hover:bg-gray-700/40">
                                        <input type="checkbox" checked={pickedUsers.includes(r.code)} onChange={() => toggle(pickedUsers, r.code, setPickedUsers)} />
                                        <span className="flex-1 min-w-0">
                                            <span className="font-medium text-gray-800 dark:text-gray-100">{r.name}</span>
                                            <span className="block text-xs text-gray-400">{r.code} · {r.phone} · {r.place}</span>
                                        </span>
                                    </label>
                                ))}
                            </div>
                        )}
                    </div>
                )}

                <div className="inline-flex items-center gap-2 px-3 py-1.5 rounded-full bg-emerald-50 dark:bg-emerald-500/10 text-emerald-700 dark:text-emerald-300 text-sm font-semibold">
                    <Users size={15} /> {audienceCount === null ? 'Counting…' : `${audienceCount} retailer${audienceCount === 1 ? '' : 's'} with WhatsApp numbers`}
                </div>
                {skippedCount > 0 && <p className="text-xs text-amber-700 dark:text-amber-400 mt-2">{skippedCount} more in this audience will be skipped because their last message failed.</p>}
                {skipped.length > 0 && (
                    <div className="mt-2">
                        <button onClick={() => setSkippedOpen(v => !v)} className="text-xs font-semibold text-blue-600 hover:underline">{skippedOpen ? 'Hide' : 'Show'} skipped retailers ({skipped.length})</button>
                        {skippedOpen && (
                            <div className="mt-2 max-h-64 overflow-y-auto border border-gray-200 dark:border-gray-700 rounded-lg divide-y divide-gray-100 dark:divide-gray-700">
                                {skipped.map(s => (
                                    <div key={s.phone} className="flex items-center gap-3 px-3 py-2 text-xs">
                                        <span className="font-mono text-gray-400">{s.phone}</span>
                                        <span className="flex-1 min-w-0">
                                            <span className="font-medium text-gray-800 dark:text-gray-100">{s.name}</span>
                                            <span className="block text-gray-400">{s.reason} · {fmt(s.at)}</span>
                                        </span>
                                        <button onClick={() => allowAgain([s.phone])} className="shrink-0 text-blue-600 font-semibold hover:underline">Send again next time</button>
                                    </div>
                                ))}
                            </div>
                        )}
                    </div>
                )}
                {mode !== 'user' && excludePhones.length > 0 && (
                    <p className="text-xs text-gray-400 mt-2">Your own numbers ({excludePhones.join(', ')}) are left out of All / Subgroup sends. Use "Send test" for them.</p>
                )}
            </div>

            {/* 4. SEND */}
            <div className={panel}>
                <div className={stepTitle}><span className={stepNo}>4</span> Test and send</div>
                <div className="flex flex-wrap items-end gap-3">
                    <div className="w-56">
                        <label className="block text-xs font-semibold text-gray-500 mb-1">Test number</label>
                        <input className={inputCls} inputMode="numeric" placeholder="10-digit mobile" value={testPhone} onChange={e => setTestPhone(e.target.value.replace(/\D/g, '').slice(0, 10))} />
                    </div>
                    <button onClick={() => send(true)} disabled={!ready || busy || testPhone.length !== 10 || job?.state === 'running'}
                        className="h-[42px] px-4 rounded-lg border border-blue-600 text-blue-600 font-semibold text-sm disabled:opacity-40 flex items-center gap-2">
                        <Send size={15} /> Send test
                    </button>
                    <div className="flex-1" />
                    <label className="flex items-center gap-2 text-xs text-gray-500">
                        <input type="checkbox" checked={force} onChange={e => setForce(e.target.checked)} /> Also resend to retailers who got this template today
                    </label>
                    <button onClick={() => setConfirmOpen(true)} disabled={!ready || busy || !audienceCount || job?.state === 'running'}
                        className="h-[42px] px-5 rounded-lg bg-emerald-600 hover:bg-emerald-700 text-white font-semibold text-sm disabled:opacity-40 flex items-center gap-2">
                        {busy ? <Loader2 size={15} className="animate-spin" /> : <Send size={15} />} Send to {audienceCount ?? '…'} retailers
                    </button>
                </div>
                {tpl && filled !== tpl.cards && <p className="text-xs text-amber-600 mt-2">Fill all {tpl.cards} cards to send — Meta only accepts exactly the number of cards the template was approved with.</p>}
                {tooLong.length > 0 && <p className="text-xs text-red-600 mt-2">Card text is over WhatsApp's 160-character limit on {tooLong.join(', ')} — shorten the item or offer.</p>}

                {job && (
                    <div className="mt-5 p-4 rounded-lg border border-gray-200 dark:border-gray-700 bg-gray-50 dark:bg-gray-900/30">
                        <div className="flex flex-wrap items-center gap-3 mb-2 text-sm">
                            <span className="font-semibold text-gray-800 dark:text-gray-100">{job.test ? 'Test' : 'Campaign'} · {job.label}</span>
                            <span className="text-xs text-gray-400">{fmt(job.startedAt)}</span>
                            <span className={`text-xs font-semibold px-2 py-0.5 rounded-full ${job.state === 'running' ? 'bg-blue-100 text-blue-700' : job.state === 'done' ? 'bg-emerald-100 text-emerald-700' : 'bg-red-100 text-red-700'}`}>{job.state}</span>
                            {job.state === 'running' && <button onClick={stop} className="ml-auto text-xs font-semibold text-red-600 flex items-center gap-1"><Square size={12} /> Stop</button>}
                        </div>
                        <div className="h-2 rounded-full bg-gray-200 dark:bg-gray-700 overflow-hidden mb-2">
                            <div className="h-full bg-emerald-500 transition-all" style={{ width: `${job.total ? ((job.sent + job.failed + job.skipped) / job.total) * 100 : 0}%` }} />
                        </div>
                        <div className="flex flex-wrap gap-4 text-xs text-gray-600 dark:text-gray-300">
                            <span>{job.sent + job.failed + job.skipped}/{job.total} processed</span>
                            <span className="text-emerald-600">✓ {job.sent} accepted</span>
                            {job.failed > 0 && <span className="text-red-600">✗ {job.failed} rejected</span>}
                            {job.skipped > 0 && <span className="text-gray-500">– {job.skipped} skipped (already got it today)</span>}
                            {job.delivery && <span className="ml-auto">WhatsApp: {job.delivery.delivered} delivered · {job.delivery.read} read · {job.delivery.sent} pending · <span className="text-red-600">{job.delivery.failed} failed</span></span>}
                        </div>
                        {job.error && <div className="text-xs text-red-600 mt-2">{job.error}</div>}
                        {job.results && job.results.length > 0 && (
                            <div className="mt-3 max-h-60 overflow-y-auto text-xs divide-y divide-gray-100 dark:divide-gray-700">
                                {[...job.results].reverse().map((r, i) => (
                                    <div key={i} className="flex gap-3 py-1">
                                        <span className="w-24 font-mono text-gray-500">{r.phone}</span>
                                        <span className="flex-1 truncate text-gray-700 dark:text-gray-200">{r.name}</span>
                                        <span className={r.status === 'sent' ? (r.delivery === 'failed' ? 'text-red-600' : 'text-emerald-600') : r.status === 'failed' ? 'text-red-600' : 'text-gray-400'}>
                                            {r.status === 'sent' ? (r.delivery || 'sent') : r.status}
                                            {(r.deliveryError || r.reason) && <span className="text-gray-400"> · {r.deliveryError || r.reason}</span>}
                                        </span>
                                    </div>
                                ))}
                            </div>
                        )}
                    </div>
                )}
            </div>

            {/* HISTORY */}
            {jobs.length > 0 && (
                <div className={panel}>
                    <div className="flex items-center mb-3">
                        <div className={`${stepTitle} mb-0`}>Recent sends</div>
                        <button onClick={loadJobs} className="ml-auto text-xs text-gray-500 hover:text-blue-600 flex items-center gap-1"><RefreshCw size={12} /> Refresh</button>
                    </div>
                    <div className="divide-y divide-gray-100 dark:divide-gray-700 text-sm">
                        {jobs.map(j => (
                            <button key={j.id} onClick={() => poll(j.id, 0)} className="w-full flex flex-wrap items-center gap-3 py-2 text-left hover:bg-gray-50 dark:hover:bg-gray-700/30 px-2 rounded">
                                <span className="w-32 text-xs text-gray-400">{fmt(j.startedAt)}</span>
                                <span className="font-medium text-gray-800 dark:text-gray-100">{j.label}</span>
                                <span className="text-xs text-gray-400">{j.test ? `test → ${j.audience?.phone || ''}` : j.audience?.mode === 'subgroup' ? `subgroups ${j.audience.subgroups?.join(', ')}` : j.audience?.mode === 'user' ? `${j.audience.users?.length} retailers` : 'all retailers'}</span>
                                <span className="ml-auto text-xs"><span className="text-emerald-600">{j.sent} sent</span>{j.failed ? <span className="text-red-600"> · {j.failed} failed</span> : null}{j.skipped ? <span className="text-gray-400"> · {j.skipped} skipped</span> : null}</span>
                            </button>
                        ))}
                    </div>
                </div>
            )}

            {/* CONFIRM */}
            {confirmOpen && tpl && (
                <div className="fixed inset-0 z-[99999] bg-black/50 flex items-center justify-center p-4" onClick={() => setConfirmOpen(false)}>
                    <div className="bg-white dark:bg-gray-800 rounded-xl shadow-2xl max-w-md w-full p-6" onClick={e => e.stopPropagation()}>
                        <h3 className="text-lg font-bold text-gray-800 dark:text-gray-100 mb-2">Send {tpl.label}?</h3>
                        <p className="text-sm text-gray-600 dark:text-gray-300 mb-1">
                            Template <b>{tpl.template}</b> with {tpl.cards} cards to <b>{audienceCount} retailers</b> ({audienceLabel}).
                        </p>
                        <p className="text-xs text-gray-500 mb-4">Each message is a paid WhatsApp marketing message. {force ? 'Retailers who already got this template today WILL get it again.' : 'Retailers who already got this template today are skipped.'}</p>
                        <div className="flex justify-end gap-2">
                            <button onClick={() => setConfirmOpen(false)} className="px-4 py-2 rounded-lg text-sm font-semibold text-gray-600 dark:text-gray-300">Cancel</button>
                            <button onClick={() => send(false)} className="px-4 py-2 rounded-lg text-sm font-semibold bg-emerald-600 text-white">Yes, send to {audienceCount}</button>
                        </div>
                    </div>
                </div>
            )}
        </div>
    );
};

export default WAPromotions;
