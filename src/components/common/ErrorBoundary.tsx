import { Component, type ReactNode } from "react";

interface Props {
  children: ReactNode;
  /** When this changes (e.g. the page path) the crash screen is cleared. */
  resetKey?: string;
  /** For extras such as notifications: if it crashes, show nothing instead of a crash screen. */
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
    // data-status="error" makes the server's PDF generator (routes/get/pdf.js) report a
    // failure instead of saving this screen as an invoice.
    return (
      <div role="alert" data-status="error" className="min-h-[70vh] flex flex-col items-center justify-center gap-3 px-6 text-center print:hidden">
        <h1 className="text-lg font-semibold text-gray-900 dark:text-white">This page could not open</h1>
        <p className="text-sm text-gray-600 dark:text-gray-400">Reload to try again. Anything not saved on this page is lost.</p>
        <button type="button" onClick={() => window.location.reload()} className="min-h-11 px-5 rounded-lg bg-brand-500 text-white text-sm font-medium">
          Reload
        </button>
      </div>
    );
  }
}

export default ErrorBoundary;
