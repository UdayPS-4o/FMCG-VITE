import { WifiOff } from 'lucide-react';

/**
 * Shown when a request failed, so it is not mistaken for an empty list.
 * compact: one row, for when older results are still on screen.
 */
const LoadError = ({ en, onRetry, compact = false }: { en: boolean; onRetry: () => void; compact?: boolean }) => (
    <div role="alert" className={`flex items-center text-center ${compact ? 'justify-center gap-3 py-3' : 'flex-col justify-center gap-3 py-16 px-6'}`}>
        {!compact && <WifiOff size={40} className="text-gray-300" aria-hidden="true" />}
        <p className="text-sm font-medium text-gray-500">
            {en ? "Couldn't load. Check your internet and try again." : 'लोड नहीं हो सका। इंटरनेट जांचें और फिर कोशिश करें।'}
        </p>
        <button type="button" onClick={onRetry} className="shrink-0 min-h-11 px-5 bg-emerald-600 text-white rounded-xl font-medium text-sm">
            {en ? 'Try again' : 'फिर कोशिश करें'}
        </button>
    </div>
);

export default LoadError;
