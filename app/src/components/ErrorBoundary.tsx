import { Component, type ReactNode } from 'react';

interface Props {
    children: ReactNode;
    /** When this changes (e.g. the page path) the crash screen is cleared. */
    resetKey?: string;
    /** For extras such as popups: if it crashes, show nothing instead of a crash screen. */
    silent?: boolean;
}

/** Keeps a crash in one part of the app from blanking all of it. React logs the error itself. */
class ErrorBoundary extends Component<Props, { failed: boolean }> {
    state = { failed: false };

    static getDerivedStateFromError() {
        return { failed: true };
    }

    componentDidUpdate(prev: Props) {
        if (this.state.failed && prev.resetKey !== this.props.resetKey) this.setState({ failed: false });
    }

    render() {
        if (!this.state.failed) return this.props.children;
        if (this.props.silent) return null;
        // Read directly: the store itself may be what crashed. Hindi is the app default.
        const en = localStorage.getItem('app_language') === 'en';
        return (
            <div role="alert" className="min-h-[70vh] flex flex-col items-center justify-center gap-3 px-6 text-center">
                <h1 className="text-lg font-bold text-gray-900">{en ? 'This page could not open' : 'यह पेज नहीं खुल सका'}</h1>
                <p className="text-sm text-gray-500">{en ? 'Reload to try again.' : 'फिर कोशिश करने के लिए रीलोड करें।'}</p>
                <button type="button" onClick={() => window.location.reload()} className="min-h-11 px-5 bg-emerald-600 text-white rounded-xl font-medium text-sm">
                    {en ? 'Reload' : 'रीलोड करें'}
                </button>
            </div>
        );
    }
}

export default ErrorBoundary;
