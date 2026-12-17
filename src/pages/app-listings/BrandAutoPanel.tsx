import React, { useEffect, useMemo, useState } from 'react';
import { toast } from 'react-toastify';
import constants from '../../constants';

interface BrandOption {
  brand_code: string;
  brand_name: string;
}

interface AutoRow {
  product_code: string;
  product_name: string;
  brand_code: string | null;
  method: string | null;
  status: 'applied' | 'suggested' | 'unknown' | 'rejected';
  detail: string | null;
  updated_at?: string;
}

interface RunSummary {
  checked: number;
  applied: number;
  suggested: number;
  unknown: number;
  skipped: number;
  searched: number;
  searchErrors: number;
  ms: number;
  at: string;
  dryRun?: boolean;
  rows?: (AutoRow & { brand_name?: string })[];
}

const METHOD_LABEL: Record<string, string> = {
  sibling: 'Similar SKU',
  learned: 'Learned',
  name: 'Name match',
  search: 'Web search',
};

type View = 'suggested' | 'unknown' | 'applied' | 'rejected';

const VIEWS: { key: View; label: string }[] = [
  { key: 'suggested', label: 'Needs review' },
  { key: 'applied', label: 'Auto-assigned' },
  { key: 'unknown', label: 'Not found' },
  { key: 'rejected', label: 'Rejected' },
];

const authHeaders = () => ({
  Authorization: `Bearer ${localStorage.getItem('token')}`,
  'Content-Type': 'application/json',
});

const BrandAutoPanel: React.FC<{ allBrands: BrandOption[]; onChanged: () => void }> = ({ allBrands, onChanged }) => {
  const [rows, setRows] = useState<AutoRow[]>([]);
  const [lastRun, setLastRun] = useState<RunSummary | null>(null);
  const [searchEnabled, setSearchEnabled] = useState(false);
  const [running, setRunning] = useState(false);
  const [preview, setPreview] = useState<RunSummary | null>(null);
  const [view, setView] = useState<View>('suggested');
  const [filter, setFilter] = useState('');
  const [picked, setPicked] = useState<Record<string, string>>({});
  const [busy, setBusy] = useState<string | null>(null);

  const brandName = useMemo(() => {
    const m: Record<string, string> = {};
    allBrands.forEach(b => { m[b.brand_code] = b.brand_name || b.brand_code; });
    return (code: string | null) => (code ? m[code] || code : '');
  }, [allBrands]);

  const load = async () => {
    try {
      const res = await fetch(`${constants.baseURL}/api/app/admin/brand-auto`, { headers: authHeaders() });
      if (!res.ok) throw new Error();
      const data = await res.json();
      setRows(data.rows || []);
      setLastRun(data.lastRun);
      setSearchEnabled(!!data.searchEnabled);
      setRunning(!!data.running);
    } catch {
      toast.error('Could not load auto brand results');
    }
  };

  useEffect(() => { load(); }, []);

  const run = async (dryRun: boolean) => {
    setRunning(true);
    try {
      const res = await fetch(`${constants.baseURL}/api/app/admin/brand-auto/run`, {
        method: 'POST', headers: authHeaders(), body: JSON.stringify({ dryRun }),
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error || 'Run failed');
      if (dryRun) {
        setPreview(data);
      } else {
        setPreview(null);
        toast.success(`Assigned ${data.applied} brands, ${data.suggested} need review`);
        onChanged();
      }
      await load();
    } catch (e: any) {
      toast.error(e.message || 'Run failed');
    } finally {
      setRunning(false);
    }
  };

  const approve = async (row: AutoRow) => {
    const brand_code = picked[row.product_code] || row.brand_code;
    if (!brand_code) return toast.error('Pick a brand first');
    setBusy(row.product_code);
    try {
      const res = await fetch(`${constants.baseURL}/api/app/admin/brand-auto/${encodeURIComponent(row.product_code)}/approve`, {
        method: 'POST', headers: authHeaders(), body: JSON.stringify({ brand_code }),
      });
      if (!res.ok) throw new Error();
      setRows(rs => rs.map(r => r.product_code === row.product_code ? { ...r, status: 'applied', brand_code, method: r.method || 'manual' } : r));
      onChanged();
    } catch {
      toast.error('Failed to apply brand');
    } finally {
      setBusy(null);
    }
  };

  const reject = async (row: AutoRow) => {
    setBusy(row.product_code);
    try {
      const res = await fetch(`${constants.baseURL}/api/app/admin/brand-auto/${encodeURIComponent(row.product_code)}/reject`, {
        method: 'POST', headers: authHeaders(),
      });
      if (!res.ok) throw new Error();
      setRows(rs => rs.map(r => r.product_code === row.product_code ? { ...r, status: 'rejected' } : r));
    } catch {
      toast.error('Failed to reject');
    } finally {
      setBusy(null);
    }
  };

  const approveAllVisible = async (list: AutoRow[]) => {
    const withBrand = list.filter(r => picked[r.product_code] || r.brand_code);
    if (!withBrand.length) return;
    if (!window.confirm(`Apply the suggested brand to ${withBrand.length} products?`)) return;
    for (const r of withBrand) await approve(r);
    toast.success(`Applied ${withBrand.length} brands`);
  };

  const counts = useMemo(() => {
    const c: Record<string, number> = {};
    rows.forEach(r => { c[r.status] = (c[r.status] || 0) + 1; });
    return c;
  }, [rows]);

  const visible = rows.filter(r => {
    if (r.status !== view) return false;
    if (!filter) return true;
    const q = filter.toLowerCase();
    return r.product_name?.toLowerCase().includes(q) || r.product_code.toLowerCase().includes(q)
      || brandName(r.brand_code).toLowerCase().includes(q);
  });

  const card = 'bg-white dark:bg-gray-800 rounded-xl shadow-sm border border-gray-100 dark:border-gray-700';
  const select = 'border border-gray-300 dark:border-gray-600 rounded-lg px-2 py-1.5 text-sm bg-white dark:bg-gray-700 text-gray-900 dark:text-white';

  return (
    <div className="space-y-4">
      {/* Summary + actions */}
      <div className={`${card} p-4 flex flex-wrap gap-4 items-center justify-between`}>
        <div className="text-sm text-gray-600 dark:text-gray-300 space-y-1">
          <div className="font-bold text-gray-900 dark:text-white">Automatic brand allocation</div>
          <div>
            Runs by itself when new items appear in the item master, and once a day.
            Uses similar SKUs, learned name patterns, brand names in the item name
            {searchEnabled ? ', and a web search for in-stock items' : ' (web search is off: SERPER_API_KEY not set)'}.
          </div>
          {lastRun && (
            <div className="text-xs text-gray-500">
              Last run {new Date(lastRun.at).toLocaleString()}: checked {lastRun.checked}, assigned {lastRun.applied},
              review {lastRun.suggested}, not found {lastRun.unknown}{lastRun.searched ? `, searched ${lastRun.searched}` : ''}
            </div>
          )}
        </div>
        <div className="flex gap-2">
          <button onClick={() => run(true)} disabled={running}
            className="px-4 py-2 rounded-lg text-sm font-semibold border border-gray-300 dark:border-gray-600 text-gray-700 dark:text-gray-200 hover:bg-gray-50 dark:hover:bg-gray-700 disabled:opacity-50">
            Preview
          </button>
          <button onClick={() => run(false)} disabled={running}
            className="px-4 py-2 rounded-lg text-sm font-bold bg-brand-600 hover:bg-brand-700 text-white disabled:opacity-50">
            {running ? 'Running…' : 'Run now'}
          </button>
        </div>
      </div>

      {/* Dry-run preview */}
      {preview && (
        <div className={`${card} p-4 space-y-2`}>
          <div className="flex justify-between items-center">
            <div className="text-sm font-bold text-gray-900 dark:text-white">
              Preview (nothing saved, web search not included): would assign {preview.applied}, review {preview.suggested}, not found {preview.unknown}
            </div>
            <button onClick={() => setPreview(null)} className="text-sm text-gray-500 hover:text-gray-700">Close</button>
          </div>
          <div className="max-h-80 overflow-auto text-xs divide-y divide-gray-100 dark:divide-gray-700">
            {(preview.rows || []).filter(r => r.brand_code).map(r => (
              <div key={r.product_code} className="py-1.5 flex flex-wrap gap-x-3">
                <span className={r.status === 'applied' ? 'text-green-600 font-semibold' : 'text-amber-600 font-semibold'}>
                  {r.status === 'applied' ? 'Assign' : 'Review'}
                </span>
                <span className="font-semibold text-gray-900 dark:text-white">{r.product_name}</span>
                <span className="text-brand-600">→ {r.brand_name || brandName(r.brand_code)}</span>
                <span className="text-gray-500">{r.detail}</span>
              </div>
            ))}
          </div>
        </div>
      )}

      {/* View switch + filter */}
      <div className="flex flex-wrap gap-3 items-center justify-between">
        <div className="flex bg-gray-100 dark:bg-gray-900 p-1 rounded-lg flex-wrap">
          {VIEWS.map(v => (
            <button key={v.key} onClick={() => setView(v.key)}
              className={`px-3 py-1.5 rounded-md text-sm font-semibold ${view === v.key ? 'bg-white dark:bg-gray-700 text-brand-600 shadow-sm' : 'text-gray-500 hover:text-gray-700'}`}>
              {v.label} ({counts[v.key] || 0})
            </button>
          ))}
        </div>
        <div className="flex gap-2 items-center">
          <input value={filter} onChange={e => setFilter(e.target.value)} placeholder="Filter…"
            className="border border-gray-300 dark:border-gray-600 rounded-lg px-3 py-1.5 text-sm bg-white dark:bg-gray-800 text-gray-900 dark:text-white" />
          {view === 'suggested' && visible.length > 0 && (
            <button onClick={() => approveAllVisible(visible)}
              className="px-3 py-1.5 rounded-lg text-sm font-bold bg-green-600 hover:bg-green-700 text-white whitespace-nowrap">
              Approve all ({visible.length})
            </button>
          )}
        </div>
      </div>

      {/* Rows */}
      <div className={`${card} divide-y divide-gray-100 dark:divide-gray-700`}>
        {visible.length === 0 && (
          <div className="p-6 text-center text-sm text-gray-500">
            {rows.length === 0 ? 'No results yet. Press "Run now".' : 'Nothing here.'}
          </div>
        )}
        {visible.slice(0, 300).map(r => (
          <div key={r.product_code} className="p-3 flex flex-col md:flex-row md:items-center gap-2 md:gap-4">
            <div className="flex-1 min-w-0">
              <div className="text-sm font-bold text-gray-900 dark:text-white truncate">{r.product_name}</div>
              <div className="text-xs text-gray-500">
                <span className="font-mono">{r.product_code}</span>
                {r.method && <span className="ml-2 px-1.5 py-0.5 rounded bg-gray-100 dark:bg-gray-700">{METHOD_LABEL[r.method] || r.method}</span>}
                {r.detail && <span className="ml-2">{r.detail}</span>}
              </div>
            </div>
            <div className="flex items-center gap-2 flex-wrap">
              {view === 'applied' ? (
                <span className="text-sm font-semibold text-brand-600">{brandName(r.brand_code)}</span>
              ) : (
                <>
                  <select value={picked[r.product_code] ?? r.brand_code ?? ''} className={select}
                    onChange={e => setPicked(p => ({ ...p, [r.product_code]: e.target.value }))}>
                    <option value="">Pick brand…</option>
                    {allBrands.map(b => <option key={b.brand_code} value={b.brand_code}>{b.brand_name || b.brand_code}</option>)}
                  </select>
                  <button onClick={() => approve(r)} disabled={busy === r.product_code || !(picked[r.product_code] || r.brand_code)}
                    className="px-3 py-1.5 rounded-lg text-sm font-bold bg-green-600 hover:bg-green-700 text-white disabled:opacity-50">
                    Apply
                  </button>
                  {view !== 'rejected' && (
                    <button onClick={() => reject(r)} disabled={busy === r.product_code}
                      className="px-3 py-1.5 rounded-lg text-sm font-semibold text-red-600 hover:bg-red-50 dark:hover:bg-red-900/20 disabled:opacity-50">
                      Reject
                    </button>
                  )}
                </>
              )}
            </div>
          </div>
        ))}
        {visible.length > 300 && <div className="p-3 text-xs text-gray-500">Showing first 300 — use the filter to narrow down.</div>}
      </div>
    </div>
  );
};

export default BrandAutoPanel;
