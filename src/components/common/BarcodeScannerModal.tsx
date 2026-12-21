import React, { useEffect, useRef, useState } from 'react';

interface BarcodeScannerModalProps {
  open: boolean;
  onClose: () => void;
  /**
   * Called with the raw decoded text. Return a short message to show as feedback
   * (e.g. "Added A-23"), with ok=false to show it as an error.
   */
  onScan: (text: string) => { ok: boolean; message: string };
  title?: string;
}

const SCANNER_ELEMENT_ID = 'barcode-scanner-region';
// Ignore the same code read again within this window (camera fires many reads per second)
const REPEAT_COOLDOWN_MS = 2500;

const beep = (ok: boolean) => {
  try {
    const Ctx = (window as any).AudioContext || (window as any).webkitAudioContext;
    if (!Ctx) return;
    const ctx = new Ctx();
    const osc = ctx.createOscillator();
    const gain = ctx.createGain();
    osc.frequency.value = ok ? 1200 : 300;
    gain.gain.value = 0.15;
    osc.connect(gain);
    gain.connect(ctx.destination);
    osc.start();
    osc.stop(ctx.currentTime + (ok ? 0.12 : 0.3));
    osc.onended = () => ctx.close();
  } catch {
    /* ignore */
  }
};

const BarcodeScannerModal: React.FC<BarcodeScannerModalProps> = ({ open, onClose, onScan, title = 'Scan Barcode' }) => {
  const scannerRef = useRef<any>(null);
  const lastReadRef = useRef<{ text: string; at: number }>({ text: '', at: 0 });
  const onScanRef = useRef(onScan);
  onScanRef.current = onScan;

  const [error, setError] = useState<string | null>(null);
  const [starting, setStarting] = useState(false);
  const [feedback, setFeedback] = useState<{ ok: boolean; message: string } | null>(null);
  const [torchOn, setTorchOn] = useState(false);
  const [torchSupported, setTorchSupported] = useState(false);

  useEffect(() => {
    if (!open) return;
    let cancelled = false;
    setError(null);
    setFeedback(null);
    setTorchOn(false);
    setTorchSupported(false);

    if (!window.isSecureContext || !navigator.mediaDevices?.getUserMedia) {
      setError('Camera is not available. Open the site over HTTPS in Chrome/Safari and allow camera access.');
      return;
    }

    const start = async () => {
      setStarting(true);
      try {
        const { Html5Qrcode, Html5QrcodeSupportedFormats } = await import('html5-qrcode');
        if (cancelled) return;
        const scanner = new Html5Qrcode(SCANNER_ELEMENT_ID, {
          verbose: false,
          formatsToSupport: [
            Html5QrcodeSupportedFormats.CODE_128,
            Html5QrcodeSupportedFormats.CODE_39,
            Html5QrcodeSupportedFormats.CODE_93,
            Html5QrcodeSupportedFormats.CODABAR,
            Html5QrcodeSupportedFormats.EAN_13,
            Html5QrcodeSupportedFormats.EAN_8,
            Html5QrcodeSupportedFormats.ITF,
            Html5QrcodeSupportedFormats.UPC_A,
            Html5QrcodeSupportedFormats.QR_CODE,
            Html5QrcodeSupportedFormats.DATA_MATRIX,
          ],
          // Uses the native BarcodeDetector (fast, Android Chrome) when present, else ZXing
          experimentalFeatures: { useBarCodeDetectorIfSupported: true },
        } as any);
        scannerRef.current = scanner;

        await scanner.start(
          { facingMode: 'environment' },
          {
            fps: 10,
            // Wide, short box suits 1D invoice barcodes
            qrbox: (w: number, h: number) => {
              const width = Math.floor(Math.min(w * 0.9, 400));
              const height = Math.floor(Math.min(h * 0.5, Math.max(120, width * 0.45)));
              return { width, height };
            },
            aspectRatio: 1.333,
            // Invoice barcodes are small: ask for HD + continuous autofocus so thin bars resolve
            videoConstraints: {
              facingMode: 'environment',
              width: { ideal: 1920 },
              height: { ideal: 1080 },
              advanced: [{ focusMode: 'continuous' } as any],
            },
          } as any,
          (decodedText: string) => {
            const text = (decodedText || '').trim();
            if (!text) return;
            const now = Date.now();
            if (lastReadRef.current.text === text && now - lastReadRef.current.at < REPEAT_COOLDOWN_MS) return;
            lastReadRef.current = { text, at: now };
            const result = onScanRef.current(text);
            setFeedback(result);
            beep(result.ok);
            if (navigator.vibrate) navigator.vibrate(result.ok ? 80 : [60, 60, 60]);
          },
          () => {
            /* per-frame "not found" – ignore */
          }
        );
        if (cancelled) {
          await scanner.stop().catch(() => {});
          return;
        }
        try {
          const caps: any = scanner.getRunningTrackCapabilities?.();
          setTorchSupported(Boolean(caps && 'torch' in caps));
        } catch {
          /* ignore */
        }
      } catch (e: any) {
        if (cancelled) return;
        const msg = String(e?.message || e || '');
        if (/NotAllowed|Permission/i.test(msg)) {
          setError('Camera permission denied. Allow camera access for this site in browser settings and try again.');
        } else if (/NotFound|Requested device not found/i.test(msg)) {
          setError('No camera found on this device.');
        } else {
          setError(`Could not start camera: ${msg}`);
        }
      } finally {
        if (!cancelled) setStarting(false);
      }
    };
    start();

    return () => {
      cancelled = true;
      const s = scannerRef.current;
      scannerRef.current = null;
      if (s) {
        Promise.resolve()
          .then(() => (s.isScanning ? s.stop() : undefined))
          .catch(() => {})
          .finally(() => {
            try {
              s.clear();
            } catch {
              /* ignore */
            }
          });
      }
    };
  }, [open]);

  const toggleTorch = async () => {
    const s = scannerRef.current;
    if (!s) return;
    try {
      await s.applyVideoConstraints({ advanced: [{ torch: !torchOn }] } as any);
      setTorchOn(v => !v);
    } catch {
      setTorchSupported(false);
    }
  };

  if (!open) return null;

  return (
    <div className="fixed inset-0 flex flex-col bg-black/90" style={{ zIndex: 100000 }}>
      <div className="flex items-center justify-between px-4 py-3 text-white">
        <h3 className="text-base font-semibold">{title}</h3>
        <div className="flex items-center gap-2">
          {torchSupported && (
            <button
              type="button"
              onClick={toggleTorch}
              className={`rounded px-3 py-1.5 text-sm font-medium ${torchOn ? 'bg-yellow-400 text-black' : 'bg-white/20 text-white'}`}
            >
              {torchOn ? 'Light On' : 'Light'}
            </button>
          )}
          <button type="button" onClick={onClose} className="rounded bg-white px-3 py-1.5 text-sm font-semibold text-black">
            Done
          </button>
        </div>
      </div>

      <div className="flex flex-1 flex-col items-center justify-center px-3">
        <div id={SCANNER_ELEMENT_ID} className="w-full max-w-md overflow-hidden rounded-lg bg-black" />
        {starting && !error && <p className="mt-3 text-sm text-gray-300">Starting camera…</p>}
        {error && <p className="mt-3 max-w-md text-center text-sm text-red-300">{error}</p>}
        {!error && !starting && (
          <p className="mt-3 text-center text-sm text-gray-300">
            Point the camera at the invoice barcode. Keep scanning — each bill is added automatically.
          </p>
        )}
        {feedback && (
          <div
            className={`mt-3 max-w-md rounded px-3 py-2 text-center text-sm font-semibold ${
              feedback.ok ? 'bg-green-600 text-white' : 'bg-red-600 text-white'
            }`}
          >
            {feedback.message}
          </div>
        )}
      </div>
    </div>
  );
};

export default BarcodeScannerModal;
