import React, { createContext, useContext, useState, useEffect } from 'react';
import { fetchProducts } from '../lib/api';
import { track } from '../lib/track';

// Types
export interface User {
    partyCode: string;
    name: string;
    mobile: string;
    address: string;
    gst: string;
    balance?: string;
    mustChangePassword: boolean;
}

export interface Scheme {
    slab1: number;
    slab2: number;
    discount: number;
}

export interface Product {
    CODE: string;
    PRODUCT: string;
    UNIT_1: string; // PCS
    UNIT_2: string; // BOX / CASE
    MULT_F: string; // Conversion Factor (1 box = MULT_F pcs)
    RATE1: string;  // Price per base unit
    MRP1?: string;
    PACK?: string;
    stock?: number;
    image_url?: string;
    schemes?: Scheme[];
}

export interface CartItem {
    product: Product;
    qtyPcs: number;
    qtyBoxes: number;
    totalQty: number;    // total in base unit (pcs)
    sch: number;
    netAmount: number;
}

interface StoreContextType {
    user: User | null;
    isLoading: boolean;
    login: (user: User, token: string) => void;
    logout: () => void;
    updateUser: (patch: Partial<User>) => void;
    cart: CartItem[];
    addToCart: (product: Product, pcs: number, boxes: number) => void;
    removeFromCart: (productCode: string) => void;
    restoreCartItem: (item: CartItem, index: number) => void;
    clearCart: () => void;
    cartTotal: number;
    /** Different products in the cart (not pieces). Every cart badge shows this. */
    cartCount: number;
    language: 'en' | 'hi';
    /** Explicit choice by the retailer (toggle / language popup); remembered app-wide. */
    setLanguage: (lang: 'en' | 'hi') => void;
    /** True once the retailer has picked a language themselves. */
    languageChosen: boolean;
}

const StoreContext = createContext<StoreContextType | undefined>(undefined);

export const StoreProvider: React.FC<{ children: React.ReactNode }> = ({ children }) => {
    const [user, setUser] = useState<User | null>(null);
    const [cart, setCart] = useState<CartItem[]>(() => {
        const stored = localStorage.getItem('app_cart');
        if (stored) {
            try { return JSON.parse(stored); } catch { return []; }
        }
        return [];
    });
    const [isLoading, setIsLoading] = useState(true);
    // Hindi by default; a language the retailer picked themselves always wins.
    const [languageChosen, setLanguageChosen] = useState(() => localStorage.getItem('app_language_chosen') === '1');
    const [language, setLanguageState] = useState<'en' | 'hi'>(() => {
        const stored = localStorage.getItem('app_language');
        if (localStorage.getItem('app_language_chosen') === '1' && (stored === 'en' || stored === 'hi')) return stored;
        return 'hi';
    });
    const setLanguage = (lang: 'en' | 'hi') => {
        localStorage.setItem('app_language_chosen', '1');
        localStorage.setItem('app_language', lang);
        setLanguageChosen(true);
        setLanguageState(lang);
        track({ ev: 'language', lang, path: window.location.pathname });
    };

    // Session expiry: the user is "logged in" from localStorage alone, so a token the
    // server no longer knows (expired / logged out from another device) made every
    // protected call fail silently (e.g. "Failed to place order"). Watch app API
    // responses and, on an invalid-session 401, drop the login (keep the cart) so
    // ProtectedRoute sends the user to /login.
    useEffect(() => {
        const origFetch = window.fetch;
        const SESSION_ERRORS = ['Invalid or expired session', 'No token provided'];
        window.fetch = async (...args: Parameters<typeof fetch>) => {
            const res = await origFetch(...args);
            if (res.status === 401 && localStorage.getItem('app_token')) {
                const url = typeof args[0] === 'string' ? args[0] : args[0] instanceof URL ? args[0].href : args[0].url;
                if (url.includes('/api/app/')) {
                    try {
                        const body = await res.clone().json();
                        if (SESSION_ERRORS.includes(body?.error)) {
                            localStorage.removeItem('app_token');
                            localStorage.removeItem('app_user');
                            setUser(null);
                        }
                    } catch { /* non-JSON 401 — ignore */ }
                }
            }
            return res;
        };
        return () => { window.fetch = origFetch; };
    }, []);

    // Hydrate user from localStorage on mount + check for pending WA Commerce cart
    useEffect(() => {
        const storedUser = localStorage.getItem('app_user');
        const storedToken = localStorage.getItem('app_token');
        if (storedUser) {
            try { setUser(JSON.parse(storedUser)); } catch { localStorage.removeItem('app_user'); }
        }
        setIsLoading(false);

        // Non-blocking: check if a WA Commerce order is waiting to be synced
        if (storedToken) {
            const API_URL = (import.meta as unknown as { env: { VITE_API_URL?: string } }).env.VITE_API_URL
                || 'http://localhost:5000/api/app';
            fetch(`${API_URL}/wa-cart`, {
                headers: { 'Authorization': `Bearer ${storedToken}` }
            })
            .then(r => r.ok ? r.json() : null)
            .then(async (data) => {
                if (!data?.waCart || data.waCart.length === 0) return;
                for (const item of data.waCart as Array<{ code: string; qty: number; price?: number }>) {
                    try {
                        const res = await fetchProducts(1, 1, '', '', '', item.code.toUpperCase());
                        if (res.data && res.data.length > 0) {
                            const product = res.data[0];
                            const rate = parseFloat(product.RATE1) || 0;
                            const qty = item.qty || 1;
                            setCart(prev => {
                                if (prev.find(ci => ci.product.CODE === product.CODE)) return prev;
                                return [...prev, {
                                    product,
                                    qtyPcs: qty,
                                    qtyBoxes: 0,
                                    totalQty: qty,
                                    netAmount: qty * rate,
                                    sch: 0,
                                }];
                            });
                        }
                    } catch { /* silent */ }
                }
            })
            .catch(() => {}); // silent — don't block app startup
        }
    }, []);

    // Persist cart changes
    useEffect(() => {
        if (cart.length > 0) {
            localStorage.setItem('app_cart', JSON.stringify(cart));
        } else {
            localStorage.removeItem('app_cart');
        }
    }, [cart]);

    // Persist language changes
    useEffect(() => {
        localStorage.setItem('app_language', language);
    }, [language]);

    const login = (userData: User, token: string) => {
        localStorage.setItem('app_token', token);
        localStorage.setItem('app_user', JSON.stringify(userData));
        setUser(userData);
    };

    const logout = () => {
        localStorage.removeItem('app_token');
        localStorage.removeItem('app_user');
        localStorage.removeItem('app_cart');
        setUser(null);
        setCart([]);
    };

    const updateUser = (patch: Partial<User>) => {
        setUser(prev => {
            if (!prev) return prev;
            const updated = { ...prev, ...patch };
            localStorage.setItem('app_user', JSON.stringify(updated));
            return updated;
        });
    };

    const addToCart = (product: Product, pcs: number, boxes: number) => {
        const conversion = parseFloat(product.MULT_F) || 1;
        const rate = parseFloat(product.RATE1) || 0;
        const totalQty = pcs + boxes * conversion;

        // Auto-calculate scheme
        let schemeDiscount = 0;
        if (product.schemes && product.schemes.length > 0) {
            const applicableSchemes = product.schemes.filter(sch => totalQty >= sch.slab1 && totalQty <= sch.slab2);
            if (applicableSchemes.length > 0) {
                schemeDiscount = applicableSchemes.reduce((sum, sch) => sum + sch.discount, 0);
            }
        }

        const grossAmount = totalQty * rate;
        const netAmount = grossAmount - (grossAmount * schemeDiscount / 100);

        setCart(prev => {
            const existing = prev.find(item => item.product.CODE === product.CODE);
            if (existing) {
                if (totalQty <= 0) return prev.filter(item => item.product.CODE !== product.CODE);
                return prev.map(item =>
                    item.product.CODE === product.CODE
                        ? { ...item, qtyPcs: pcs, qtyBoxes: boxes, totalQty, netAmount, sch: schemeDiscount }
                        : item
                );
            }
            if (totalQty <= 0) return prev;
            return [...prev, { product, qtyPcs: pcs, qtyBoxes: boxes, totalQty, netAmount, sch: schemeDiscount }];
        });
    };

    const removeFromCart = (productCode: string) =>
        setCart(prev => prev.filter(item => item.product.CODE !== productCode));

    // Undo for a removed line: put it back where it was
    const restoreCartItem = (item: CartItem, index: number) =>
        setCart(prev => {
            if (prev.some(ci => ci.product.CODE === item.product.CODE)) return prev;
            const next = [...prev];
            next.splice(Math.min(index, next.length), 0, item);
            return next;
        });

    const clearCart = () => setCart([]);

    const cartTotal = cart.reduce((sum, item) => sum + item.netAmount, 0);
    const cartCount = cart.length;

    return (
        <StoreContext.Provider value={{
            user, isLoading,
            login, logout, updateUser,
            cart, addToCart, removeFromCart, restoreCartItem, clearCart,
            cartTotal, cartCount,
            language, setLanguage, languageChosen,
        }}>
            {children}
        </StoreContext.Provider>
    );
};

export const useStore = () => {
    const context = useContext(StoreContext);
    if (!context) throw new Error('useStore must be used within a StoreProvider');
    return context;
};
