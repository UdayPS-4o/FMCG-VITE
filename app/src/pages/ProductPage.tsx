import { useState, useEffect, useRef, useCallback } from 'react';
import { useParams, useNavigate, Link, useSearchParams } from 'react-router-dom';
import { fetchProducts, getImageUrl, identifyByPhone } from '../lib/api';
import { useStore, type Product } from '../context/StoreContext';
import LoadError from '../components/LoadError';
import { slabRange } from '../lib/cartFx';
import BottomNav from '../components/BottomNav';
import { track, isLandingProduct } from '../lib/track';
import {
    ArrowLeft, ArrowRight, ExternalLink, LayoutGrid, ShoppingCart, MessageCircle, Package, Tag,
    Loader2, AlertCircle, CheckCircle, Star, User, Sparkles, Phone, X
} from 'lucide-react';

type Lang = 'en' | 'hi';
const TEXT = {
    en: {
        identifying: 'Identifying you…', loading: 'Loading product…',
        notFound: 'Product Not Found', notFoundSub: "This product doesn't exist or may be discontinued.", browse: 'Browse Products',
        welcome: 'Welcome', signedIn: 'Signed in automatically.', itemsAdded: (n: number) => `${n} item${n > 1 ? 's' : ''} added to cart 🛒`,
        code: 'Code', inStock: 'In Stock', outOfStock: 'Out of Stock', off: 'OFF', pack: 'Pack', unit: 'Unit',
        schemes: 'Available Schemes', buy: 'Buy', browseAll: 'Browse all products', openChrome: 'Open in Chrome',
        case: 'Case', pcs: 'Pcs', qty: 'Qty', total: 'Total',
        addToCart: 'Add to Cart', updateCart: 'Update Cart', added: 'Added!',
        enterPhone: 'Enter your WhatsApp number', phonePh: '10-digit number', go: 'Go',
        phoneNote: 'Your registered WhatsApp number — no OTP needed',
        orderWa: 'Order with WhatsApp Number', chatWa: 'Chat on WhatsApp', or: 'Or', signInPw: 'sign in with password',
        errPhone: 'Enter a valid 10-digit WhatsApp number', errNotReg: 'This number is not registered with us. Contact: 8080121020',
        errVerify: 'Could not verify. Try again or use WhatsApp button below.',
    },
    hi: {
        identifying: 'आपकी पहचान हो रही है…', loading: 'प्रोडक्ट लोड हो रहा है…',
        notFound: 'प्रोडक्ट नहीं मिला', notFoundSub: 'यह प्रोडक्ट उपलब्ध नहीं है या बंद हो चुका है।', browse: 'प्रोडक्ट देखें',
        welcome: 'स्वागत है', signedIn: 'आप अपने-आप लॉग-इन हो गए हैं।', itemsAdded: (n: number) => `${n} आइटम कार्ट में जोड़े गए 🛒`,
        code: 'कोड', inStock: 'स्टॉक में है', outOfStock: 'स्टॉक में नहीं', off: 'छूट', pack: 'पैक', unit: 'यूनिट',
        schemes: 'उपलब्ध स्कीम', buy: 'खरीदें', browseAll: 'सभी प्रोडक्ट देखें', openChrome: 'Chrome में खोलें',
        case: 'पेटी', pcs: 'पीस', qty: 'मात्रा', total: 'कुल',
        addToCart: 'कार्ट में जोड़ें', updateCart: 'कार्ट अपडेट करें', added: 'जोड़ दिया!',
        enterPhone: 'अपना व्हाट्सऐप नंबर डालें', phonePh: '10 अंकों का नंबर', go: 'आगे',
        phoneNote: 'आपका रजिस्टर्ड व्हाट्सऐप नंबर — OTP की ज़रूरत नहीं',
        orderWa: 'व्हाट्सऐप नंबर से ऑर्डर करें', chatWa: 'व्हाट्सऐप पर बात करें', or: 'या', signInPw: 'पासवर्ड से साइन इन करें',
        errPhone: 'सही 10 अंकों का व्हाट्सऐप नंबर डालें', errNotReg: 'यह नंबर हमारे पास रजिस्टर्ड नहीं है। संपर्क करें: 8080121020',
        errVerify: 'पहचान नहीं हो पाई। दोबारा कोशिश करें या नीचे व्हाट्सऐप बटन दबाएँ।',
    },
};

// Android links tapped in WhatsApp open in its own built-in browser ("... WA4A/2.26.x" user agent).
// An intent: link hands the page over to Chrome; the full URL keeps ?phone= so the retailer stays identified.
const inWhatsAppAndroid = /Android/i.test(navigator.userAgent) && /WA4A\//.test(navigator.userAgent);
const chromeUrl = () => {
    const { host, pathname, search, href } = window.location;
    return `intent://${host}${pathname}${search}#Intent;scheme=https;package=com.android.chrome;S.browser_fallback_url=${encodeURIComponent(href)};end`;
};

const ProductPage = () => {
    const { code } = useParams<{ code: string }>();
    const [searchParams] = useSearchParams();
    const navigate = useNavigate();
    const { user, login, addToCart, cart, language: lang, setLanguage, languageChosen } = useStore();
    const t = TEXT[lang as Lang];
    const toggleLang = () => setLanguage(lang === 'hi' ? 'en' : 'hi');

    // Language popup: shown until the retailer picks a language once. Closes on tap,
    // or by itself after 10 s (then Hindi, the default, stays).
    const [pickerOpen, setPickerOpen] = useState(!languageChosen);
    const [pickerFading, setPickerFading] = useState(false);
    const closePicker = () => {
        setPickerFading(true);
        setTimeout(() => setPickerOpen(false), 350);
    };
    const pickLanguage = (l: Lang) => { setLanguage(l); closePicker(); };
    const LangToggle = (
        <button
            onClick={toggleLang}
            aria-label="Change language"
            className="shrink-0 flex items-center rounded-full border border-gray-200 bg-gray-50 p-0.5 text-[11px] font-bold"
        >
            <span className={`px-2 py-0.5 rounded-full ${lang === 'en' ? 'bg-emerald-500 text-white' : 'text-gray-500'}`}>EN</span>
            <span className={`px-2 py-0.5 rounded-full ${lang === 'hi' ? 'bg-emerald-500 text-white' : 'text-gray-500'}`}>हिं</span>
        </button>
    );

    // Height of the fixed welcome bar + header (the welcome text can wrap to two lines)
    const [topBarH, setTopBarH] = useState(64);
    const topBarObserver = useRef<ResizeObserver | null>(null);
    const topBarRef = useCallback((el: HTMLDivElement | null) => {
        topBarObserver.current?.disconnect();
        if (!el) return;
        const measure = () => setTopBarH(el.offsetHeight);
        measure();
        if (typeof ResizeObserver === 'undefined') return;
        topBarObserver.current = new ResizeObserver(measure);
        topBarObserver.current.observe(el);
    }, []);

    const [product, setProduct] = useState<Product | null>(null);
    const [loading, setLoading] = useState(true);
    const [notFound, setNotFound] = useState(false);
    const [loadError, setLoadError] = useState(false);
    const [attempt, setAttempt] = useState(0); // bumped by "Try again"
    const [qty, setQty] = useState(1);        // pieces (UNIT_1)
    const [boxQty, setBoxQty] = useState(0);  // cases (UNIT_2)
    const qtySynced = useRef(false);
    const [addedToCart, setAddedToCart] = useState(false);
    const [imgError, setImgError] = useState(false);

    // WhatsApp auto-login via ?phone= URL param
    const [waIdentifying, setWaIdentifying] = useState(false);
    const [waWelcome, setWaWelcome] = useState('');
    const [waCartLoaded, setWaCartLoaded] = useState(0); // number of WA cart items loaded
    const waAttempted = useRef(false);

    // Manual phone entry flow (for catalogue links without ?phone=)
    const [showPhoneInput, setShowPhoneInput] = useState(false);
    const [phoneInput, setPhoneInput] = useState('');
    const [phoneLoading, setPhoneLoading] = useState(false);
    const [phoneError, setPhoneError] = useState('');

    // ── Auto-identify via URL ?phone= param ──────────────────────────────────
    useEffect(() => {
        const phone = searchParams.get('phone');
        if (!phone || user || waAttempted.current) return;
        waAttempted.current = true;

        const tryIdentify = async () => {
            setWaIdentifying(true);
            try {
                const data = await identifyByPhone(phone);
                if (data.success && data.token && data.user) {
                    localStorage.setItem('app_token', data.token);
                    localStorage.setItem('app_user', JSON.stringify(data.user));
                    login(data.user, data.token);
                    setWaWelcome(data.user.name || 'Customer');
                    // Pre-populate cart from pending WA Commerce order
                    if (data.waCart && data.waCart.length > 0) {
                        await populateWaCart(data.waCart);
                    }
                }
            } catch {
                // Silent fail — show manual input instead
            } finally {
                setWaIdentifying(false);
            }
        };
        tryIdentify();
    }, [searchParams, user, login]);

    // ── Populate cart from WA Commerce order items ───────────────────────────
    const populateWaCart = async (waItems: Array<{ code: string; qty: number; price?: number }>) => {
        let added = 0;
        for (const item of waItems) {
            try {
                const res = await fetchProducts(1, 1, '', '', '', item.code.toUpperCase());
                if (res.data && res.data.length > 0) {
                    addToCart(res.data[0], item.qty, 0);
                    added++;
                }
            } catch {
                // ignore individual product fetch errors
            }
        }
        if (added > 0) {
            setWaWelcome(prev => prev); // keep welcome banner
            // Show cart pre-load notice
            setWaCartLoaded(added);
        }
    };

    // ── Manual phone entry ───────────────────────────────────────────────────
    const handlePhoneSubmit = async () => {
        const cleaned = phoneInput.replace(/\D/g, '');
        if (cleaned.length < 10) {
            setPhoneError(t.errPhone);
            return;
        }
        setPhoneError('');
        setPhoneLoading(true);
        try {
            const data = await identifyByPhone(cleaned);
            if (data.success && data.token && data.user) {
                localStorage.setItem('app_token', data.token);
                localStorage.setItem('app_user', JSON.stringify(data.user));
                login(data.user, data.token);
                setWaWelcome(data.user.name || 'Customer');
                setShowPhoneInput(false);
                // Pre-populate cart from pending WA Commerce order
                if (data.waCart && data.waCart.length > 0) {
                    await populateWaCart(data.waCart);
                }
            }
        } catch (err: unknown) {
            const msg = err instanceof Error ? err.message : '';
            if (msg.includes('not registered')) {
                setPhoneError(t.errNotReg);
            } else {
                setPhoneError(t.errVerify);
            }
        } finally {
            setPhoneLoading(false);
        }
    };

    // ── Product fetch ─────────────────────────────────────────────────────────
    useEffect(() => {
        if (!code) return;
        const load = async () => {
            setLoading(true);
            setLoadError(false);
            try {
                const res = await fetchProducts(1, 1, '', '', '', code.toUpperCase());
                if (res.data && res.data.length > 0) {
                    setProduct(res.data[0]);
                    const path = `/product/${code}`;
                    track({ ev: 'product_open', path, code: res.data[0].CODE, pname: res.data[0].PRODUCT, landing: isLandingProduct(window.location.pathname) });
                } else {
                    setNotFound(true);
                }
            } catch {
                setLoadError(true);
            } finally {
                setLoading(false);
            }
        };
        load();
    }, [code, attempt]);

    const cartItem = product ? cart.find(i => i.product.CODE === product.CODE) : null;

    const pageReady = !loading && !waIdentifying;
    useEffect(() => {
        if (!pickerOpen || pickerFading || !pageReady) return;
        const timer = setTimeout(closePicker, 10000);
        return () => clearTimeout(timer);
    }, [pickerOpen, pickerFading, pageReady]);

    // Start the steppers from what is already in the cart (once per product)
    useEffect(() => {
        if (!cartItem || qtySynced.current) return;
        qtySynced.current = true;
        setQty(cartItem.qtyPcs || 0);
        setBoxQty(cartItem.qtyBoxes || 0);
    }, [cartItem]);

    const handleAddToCart = () => {
        if (!product) return;
        if (!user) { setShowPhoneInput(true); return; }
        const mult = parseFloat(product.MULT_F) || 1;
        const caseAllowed = mult > 1 && !!product.UNIT_2 && product.UNIT_2.toUpperCase() !== (product.UNIT_1 || '').toUpperCase();
        const boxes = caseAllowed ? boxQty : 0;
        if (qty + boxes <= 0) return;
        addToCart(product, qty, boxes);
        track({ ev: 'add_to_cart', path: window.location.pathname, code: product.CODE, pname: product.PRODUCT, qty: `${boxes} ${product.UNIT_2 || 'case'} + ${qty} ${product.UNIT_1 || 'pcs'}` });
        setAddedToCart(true);
        setTimeout(() => setAddedToCart(false), 2000);
    };

    const handleWhatsApp = () => {
        const msg = product
            ? `Hi, I'm interested in *${product.PRODUCT}* (Code: ${product.CODE}).`
            : 'Hi, I need product information.';
        window.open(`https://wa.me/918080121020?text=${encodeURIComponent(msg)}`, '_blank');
    };

    // ── Loading ───────────────────────────────────────────────────────────────
    if (loading || waIdentifying) {
        return (
            <div className="min-h-screen bg-[#f8f9fa] flex items-center justify-center">
                <div className="flex flex-col items-center gap-3 text-gray-400">
                    <Loader2 className="animate-spin text-emerald-500" size={32} />
                    <span className="text-sm">
                        {waIdentifying ? t.identifying : t.loading}
                    </span>
                </div>
            </div>
        );
    }

    if (loadError) {
        return (
            <div className="min-h-screen bg-[#f8f9fa] flex flex-col items-center justify-center">
                <LoadError en={lang === 'en'} onRetry={() => setAttempt(n => n + 1)} />
            </div>
        );
    }

    if (notFound || !product) {
        return (
            <div className="min-h-screen bg-[#f8f9fa] flex flex-col items-center justify-center px-6 text-center">
                <AlertCircle size={48} className="text-gray-300 mb-4" />
                <h1 className="text-xl font-semibold text-gray-700 mb-2">{t.notFound}</h1>
                <p className="text-gray-400 text-sm mb-6">{t.notFoundSub}</p>
                <Link to="/" className="px-5 py-2.5 bg-emerald-500 text-white rounded-xl font-medium text-sm">
                    {t.browse}
                </Link>
            </div>
        );
    }

    const price = parseFloat(product.RATE1) || 0;
    const mrp = parseFloat(product.MRP1 || '0') || 0;
    const discount = mrp > 0 && price > 0 ? Math.round(((mrp - price) / mrp) * 100) : 0;
    const inStock = (product.stock ?? 1) > 0;
    const imageUrl = product.image_url ? getImageUrl(product.image_url) : null;
    const conversion = parseFloat(product.MULT_F) || 1;
    // Case option only when the item really has a bigger pack (e.g. 1 Box = 48 PCS)
    const hasCase = conversion > 1 && !!product.UNIT_2 && product.UNIT_2.toUpperCase() !== (product.UNIT_1 || '').toUpperCase();
    const totalPcs = qty + (hasCase ? boxQty * conversion : 0);
    const totalAmount = totalPcs * price;

    // Opened straight from a link there is no page to go back to, so go to the product list
    const goBack = () => (isLandingProduct(window.location.pathname) ? navigate('/') : navigate(-1));

    return (
        <div className="min-h-screen bg-[#f8f9fa] flex flex-col">

            <div ref={topBarRef} className="fixed top-0 left-0 right-0 z-50">
            {/* ── Welcome banner (auto-identified) ── */}
            {waWelcome && (
                <div className="bg-[#25D366] text-white px-4 py-2.5 flex items-center gap-2">
                    <Sparkles size={16} className="shrink-0" />
                    <p className="text-sm font-medium flex-1">
                        {t.welcome}, <span className="font-bold">{waWelcome}</span>! {t.signedIn}
                        {waCartLoaded > 0 && (
                            <span className="ml-1 font-normal"> · {t.itemsAdded(waCartLoaded)}</span>
                        )}
                    </p>
                    <button onClick={() => setWaWelcome('')} className="text-white/70 hover:text-white text-xl leading-none">×</button>
                </div>
            )}

            {/* ── Header ── */}
            <header className="bg-white border-b border-gray-100 px-4 py-3">
                <div className="flex items-center gap-3">
                    <button onClick={goBack} aria-label="Back" className="p-2 -ml-2 text-gray-600 hover:bg-gray-50 rounded-full">
                        <ArrowLeft size={20} />
                    </button>
                    <div className="flex-1 min-w-0">
                        <h1 className="text-sm font-semibold text-gray-800 truncate">{product.PRODUCT}</h1>
                        <p className="text-xs text-gray-400">{t.code}: {product.CODE}</p>
                    </div>
                    {LangToggle}
                    {user && (
                        <div className="flex items-center gap-1">
                            {waWelcome && (
                                <div className="flex items-center gap-1 px-2.5 py-1 bg-emerald-50 rounded-full">
                                    <User size={11} className="text-emerald-600" />
                                    <span className="text-[11px] font-semibold text-emerald-700 max-w-[80px] truncate">{user.name}</span>
                                </div>
                            )}
                            <Link to="/cart" className="relative p-2 text-gray-600 hover:bg-gray-50 rounded-full">
                                <ShoppingCart size={20} />
                                {cart.length > 0 && (
                                    <span className="absolute -top-0.5 -right-0.5 w-4 h-4 bg-emerald-500 text-white text-[9px] font-bold rounded-full flex items-center justify-center">
                                        {cart.length}
                                    </span>
                                )}
                            </Link>
                        </div>
                    )}
                </div>
            </header>
            </div>

            {/* ── Content ── */}
            <div className={`flex-1 ${user ? 'pb-72' : 'pb-48'}`} style={{ paddingTop: topBarH }}>

                {/* Way into the rest of the catalogue, before anything else */}
                <div className="flex gap-2 bg-white px-4 pt-3">
                    <Link to="/" className="flex-1 flex items-center justify-center gap-2 rounded-xl border border-emerald-200 bg-emerald-50 py-3 text-sm font-bold text-emerald-700 active:scale-95 transition-all">
                        <LayoutGrid size={16} /> {t.browseAll} <ArrowRight size={16} />
                    </Link>
                    {inWhatsAppAndroid && (
                        <a href={chromeUrl()} className="shrink-0 flex items-center gap-1.5 rounded-xl border border-gray-200 px-3 py-3 text-xs font-semibold text-gray-600 active:scale-95 transition-all">
                            <ExternalLink size={14} /> {t.openChrome}
                        </a>
                    )}
                </div>

                {/* Product Image */}
                <div className="bg-white">
                    {imageUrl && !imgError ? (
                        <img
                            src={imageUrl}
                            alt={product.PRODUCT}
                            onError={() => setImgError(true)}
                            className="w-full h-72 object-contain p-4"
                        />
                    ) : (
                        <div className="w-full h-72 flex items-center justify-center bg-gray-50">
                            <Package size={64} className="text-gray-200" />
                        </div>
                    )}
                </div>

                {/* Product Info */}
                <div className="px-4 py-5 bg-white mt-2">
                    <div className="flex items-start justify-between gap-3 mb-3">
                        <h2 className="text-lg font-bold text-gray-900 leading-tight flex-1">{product.PRODUCT}</h2>
                        <span className={`shrink-0 mt-0.5 px-2.5 py-1 rounded-full text-xs font-semibold ${inStock ? 'bg-emerald-50 text-emerald-600' : 'bg-red-50 text-red-500'}`}>
                            {inStock ? <span className="flex items-center gap-1"><CheckCircle size={11} /> {t.inStock}</span> : t.outOfStock}
                        </span>
                    </div>

                    <div className="flex items-end gap-3 mb-4">
                        <span className="text-2xl font-bold text-gray-900">₹{price.toFixed(2)}</span>
                        {mrp > 0 && mrp !== price && (
                            <>
                                <span className="text-base text-gray-400 line-through mb-0.5">₹{mrp.toFixed(2)}</span>
                                {discount > 0 && (
                                    <span className="mb-0.5 px-2 py-0.5 bg-orange-100 text-orange-600 text-xs font-bold rounded-full flex items-center gap-1">
                                        <Tag size={10} /> {discount}% {t.off}
                                    </span>
                                )}
                            </>
                        )}
                    </div>

                    <div className="flex gap-2 flex-wrap">
                        {product.PACK && (
                            <div className="flex items-center gap-1.5 px-3 py-1.5 bg-gray-50 rounded-lg">
                                <Package size={13} className="text-gray-400" />
                                <span className="text-xs text-gray-600 font-medium">{t.pack}: {product.PACK}</span>
                            </div>
                        )}
                        <div className="flex items-center gap-1.5 px-3 py-1.5 bg-gray-50 rounded-lg">
                            <span className="text-xs text-gray-600 font-medium">1 {product.UNIT_2} = {conversion} {product.UNIT_1}</span>
                        </div>
                        <div className="flex items-center gap-1.5 px-3 py-1.5 bg-gray-50 rounded-lg">
                            <span className="text-xs text-gray-600 font-medium">{t.unit}: {product.UNIT_1}</span>
                        </div>
                    </div>
                </div>

                {/* Schemes */}
                {product.schemes && product.schemes.length > 0 && (
                    <div className="mx-4 mt-3 p-4 bg-white rounded-2xl">
                        <div className="flex items-center gap-2 mb-3">
                            <Star size={14} className="text-amber-500" />
                            <span className="text-sm font-semibold text-gray-800">{t.schemes}</span>
                        </div>
                        <div className="space-y-2">
                            {product.schemes.map((sch, i) => (
                                <div key={i} className="flex items-center justify-between px-3 py-2 bg-amber-50 rounded-xl">
                                    <span className="text-xs text-gray-600">{t.buy} {slabRange(sch)} {product.UNIT_1}</span>
                                    <span className="text-xs font-bold text-amber-600">{sch.discount}% {t.off}</span>
                                </div>
                            ))}
                        </div>
                    </div>
                )}
            </div>

            {/* ── Fixed Bottom Actions ── */}
            <div
                className={`fixed left-0 right-0 z-40 bg-white px-4 py-3 space-y-2 ${user ? 'rounded-2xl mx-3 shadow-[0_6px_24px_rgba(15,23,42,0.12)] border border-gray-100' : 'border-t border-gray-100'}`}
                style={{ bottom: user ? 'calc(84px + env(safe-area-inset-bottom))' : 0 }}
            >

                {user ? (
                    /* Logged in: Case + Pcs steppers + Add to Cart */
                    <div className="space-y-2">
                    <div className="flex gap-2">
                        {hasCase && (
                            <div className="flex-1 flex flex-col items-center bg-gray-100 rounded-xl px-2 py-1">
                                <span className="text-[10px] font-semibold text-gray-500 uppercase">{t.case} ({product.UNIT_2} = {conversion})</span>
                                <div className="flex items-center">
                                    <button onClick={() => setBoxQty(b => Math.max(0, b - 1))} className="w-8 h-8 flex items-center justify-center text-gray-600 font-bold text-lg">−</button>
                                    <input type="text" inputMode="numeric" pattern="[0-9]*" value={boxQty} aria-label="Cases"
                                        onFocus={e => e.target.select()}
                                        onChange={e => setBoxQty(parseInt(e.target.value.replace(/\D/g, ''), 10) || 0)}
                                        className="w-14 h-8 text-center text-base font-semibold text-gray-800 bg-white border border-gray-300 rounded-lg focus:outline-none focus:ring-2 focus:ring-emerald-500/40" />
                                    <button onClick={() => setBoxQty(b => b + 1)} className="w-8 h-8 flex items-center justify-center text-gray-600 font-bold text-lg">+</button>
                                </div>
                            </div>
                        )}
                        <div className="flex-1 flex flex-col items-center bg-gray-100 rounded-xl px-2 py-1">
                            <span className="text-[10px] font-semibold text-gray-500 uppercase">{hasCase ? t.pcs : t.qty} ({product.UNIT_1 || 'PCS'})</span>
                            <div className="flex items-center">
                                <button onClick={() => setQty(q => Math.max(0, q - 1))} className="w-8 h-8 flex items-center justify-center text-gray-600 font-bold text-lg">−</button>
                                <input type="text" inputMode="numeric" pattern="[0-9]*" value={qty} aria-label="Pieces"
                                        onFocus={e => e.target.select()}
                                        onChange={e => setQty(parseInt(e.target.value.replace(/\D/g, ''), 10) || 0)}
                                        className="w-14 h-8 text-center text-base font-semibold text-gray-800 bg-white border border-gray-300 rounded-lg focus:outline-none focus:ring-2 focus:ring-emerald-500/40" />
                                <button onClick={() => setQty(q => q + 1)} className="w-8 h-8 flex items-center justify-center text-gray-600 font-bold text-lg">+</button>
                            </div>
                        </div>
                    </div>
                    {hasCase && (
                        <div className="text-center text-xs text-gray-500">
                            {t.total}: <span className="font-semibold text-gray-800">{totalPcs} {product.UNIT_1 || 'PCS'}</span> · ₹{totalAmount.toFixed(2)}
                        </div>
                    )}
                    <div className="flex gap-3">
                        <button
                            onClick={handleAddToCart}
                            disabled={!inStock || totalPcs <= 0}
                            className={`flex-1 flex items-center justify-center gap-2 py-3 rounded-xl font-semibold text-sm transition-all ${
                                addedToCart ? 'bg-emerald-500 text-white scale-95'
                                : cartItem ? 'bg-emerald-50 text-emerald-700 border border-emerald-200'
                                : inStock ? 'bg-emerald-500 text-white hover:bg-emerald-600 active:scale-95'
                                : 'bg-gray-200 text-gray-400 cursor-not-allowed'
                            }`}
                        >
                            {addedToCart ? <><CheckCircle size={16} /> {t.added}</>
                                : cartItem ? <><ShoppingCart size={16} /> {t.updateCart}</>
                                : <><ShoppingCart size={16} /> {t.addToCart}</>}
                        </button>
                    </div>
                    </div>
                ) : showPhoneInput ? (
                    /* Phone entry flow */
                    <div className="space-y-2">
                        <div className="flex items-center gap-2">
                            <span className="text-sm font-semibold text-gray-700 flex items-center gap-1.5">
                                <Phone size={14} className="text-emerald-500" /> {t.enterPhone}
                            </span>
                            <button onClick={() => { setShowPhoneInput(false); setPhoneError(''); setPhoneInput(''); }} className="ml-auto text-gray-400 hover:text-gray-600">
                                <X size={16} />
                            </button>
                        </div>
                        <div className="flex gap-2">
                            <div className="flex items-center px-3 bg-gray-100 rounded-xl border border-gray-200 text-sm font-medium text-gray-500">
                                +91
                            </div>
                            <input
                                type="tel"
                                inputMode="numeric"
                                maxLength={10}
                                value={phoneInput}
                                onChange={e => { setPhoneInput(e.target.value.replace(/\D/g, '')); setPhoneError(''); }}
                                onKeyDown={e => e.key === 'Enter' && handlePhoneSubmit()}
                                placeholder={t.phonePh}
                                autoFocus
                                className="flex-1 px-3 py-2.5 bg-gray-100 rounded-xl text-sm focus:outline-none focus:ring-2 focus:ring-emerald-500/30 border border-gray-200"
                            />
                            <button
                                onClick={handlePhoneSubmit}
                                disabled={phoneLoading || phoneInput.length < 10}
                                className="px-4 py-2.5 bg-emerald-500 text-white rounded-xl font-semibold text-sm disabled:opacity-50 active:scale-95 transition-all"
                            >
                                {phoneLoading ? <Loader2 size={16} className="animate-spin" /> : t.go}
                            </button>
                        </div>
                        {phoneError && <p className="text-xs text-red-500">{phoneError}</p>}
                        <p className="text-[11px] text-gray-400 text-center">{t.phoneNote}</p>
                    </div>
                ) : (
                    /* Not logged in: primary CTA + WhatsApp fallback */
                    <>
                        <button
                            onClick={() => setShowPhoneInput(true)}
                            className="w-full flex items-center justify-center gap-2 py-3 bg-emerald-500 text-white rounded-xl font-semibold text-sm hover:bg-emerald-600 active:scale-95 transition-all"
                        >
                            <Phone size={16} /> {t.orderWa}
                        </button>
                        <button
                            onClick={handleWhatsApp}
                            className="w-full flex items-center justify-center gap-2 py-2.5 bg-[#25D366] text-white rounded-xl font-semibold text-sm hover:opacity-90 active:scale-95 transition-all"
                        >
                            <MessageCircle size={16} /> {t.chatWa}
                        </button>
                        <p className="text-center text-[11px] text-gray-400">
                            {t.or}{' '}
                            <button onClick={() => navigate('/login')} className="text-emerald-600 font-medium underline">
                                {t.signInPw}
                            </button>
                        </p>
                    </>
                )}
            </div>

            {user && <BottomNav />}

            {/* ── Language popup ── */}
            {pickerOpen && (
                <div
                    className={`fixed inset-0 z-[70] flex items-center justify-center bg-black/40 px-6 transition-opacity duration-300 ${pickerFading ? 'opacity-0 pointer-events-none' : 'opacity-100'}`}
                    onClick={closePicker}
                >
                    <style>{`@keyframes langbar{from{width:100%}to{width:0%}}`}</style>
                    <div className="w-full max-w-xs rounded-2xl bg-white p-5 shadow-2xl" onClick={e => e.stopPropagation()}>
                        <p className="text-center text-base font-bold text-gray-800">भाषा चुनें</p>
                        <p className="mb-4 text-center text-xs text-gray-500">Choose your language</p>
                        <div className="grid grid-cols-2 gap-3">
                            <button
                                onClick={() => pickLanguage('hi')}
                                className={`rounded-xl border-2 py-4 text-lg font-bold active:scale-95 transition ${lang === 'hi' ? 'border-emerald-500 bg-emerald-50 text-emerald-700' : 'border-gray-200 text-gray-700'}`}
                            >
                                हिंदी
                            </button>
                            <button
                                onClick={() => pickLanguage('en')}
                                className={`rounded-xl border-2 py-4 text-lg font-bold active:scale-95 transition ${lang === 'en' ? 'border-emerald-500 bg-emerald-50 text-emerald-700' : 'border-gray-200 text-gray-700'}`}
                            >
                                English
                            </button>
                        </div>
                        <div className="mt-4 h-1 overflow-hidden rounded-full bg-gray-100">
                            <div
                                className="h-full bg-emerald-400"
                                style={{ animation: pageReady && !pickerFading ? 'langbar 10s linear forwards' : 'none' }}
                            />
                        </div>
                    </div>
                </div>
            )}
        </div>
    );
};

export default ProductPage;
