import React, { useEffect, useMemo, useState } from 'react';
import constants from '../../constants';
import { buildSegments, findStops, lengthM, RoutePoint, STOP_MIN_MINUTES, usablePoints } from '../../utils/routeTrack';
import RouteMap, { fmtTime } from './RouteMap';

interface Props {
  userId: number;
  userName: string;
  onClose: () => void;
}

const todayIST = () => new Date(Date.now() + 5.5 * 60 * 60 * 1000).toISOString().split('T')[0];

const fmtDuration = (minutes: number) => {
  const h = Math.floor(minutes / 60);
  const m = Math.round(minutes % 60);
  return h ? `${h}h ${m}m` : `${m}m`;
};

const UserRouteModal: React.FC<Props> = ({ userId, userName, onClose }) => {
  const [date, setDate] = useState(todayIST());
  const [points, setPoints] = useState<RoutePoint[]>([]);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [focus, setFocus] = useState<{ latitude: number; longitude: number } | null>(null);

  useEffect(() => {
    let cancelled = false;
    const load = async () => {
      setLoading(true);
      setError(null);
      try {
        const res = await fetch(`${constants.baseURL}/api/attendance/admin/route?userId=${userId}&date=${date}`, {
          headers: { Authorization: `Bearer ${localStorage.getItem('token')}` },
        });
        if (!res.ok) throw new Error(`HTTP ${res.status}`);
        const data = await res.json();
        if (!cancelled) setPoints(data.points || []);
      } catch (e) {
        if (!cancelled) {
          setPoints([]);
          setError('Could not load route');
          console.error('Route load failed:', e);
        }
      } finally {
        if (!cancelled) setLoading(false);
      }
    };
    load();
    return () => { cancelled = true; };
  }, [userId, date]);

  const clean = useMemo(() => usablePoints(points), [points]);
  const segments = useMemo(() => buildSegments(clean), [clean]);
  const stops = useMemo(() => findStops(clean), [clean]);
  const km = segments.reduce((sum, seg) => sum + lengthM(seg.points), 0) / 1000;
  const hasGaps = segments.some(seg => seg.gap);

  const first = clean[0];
  const last = clean[clean.length - 1];

  return (
    <div className="fixed inset-0 bg-black bg-opacity-50 flex items-center justify-center z-[100000] p-2 sm:p-4">
      <div className="bg-white dark:bg-gray-800 rounded-lg w-full max-w-5xl max-h-[95vh] flex flex-col overflow-hidden">
        <div className="flex flex-wrap items-center justify-between gap-3 p-4 border-b border-gray-200 dark:border-gray-700">
          <h3 className="text-lg font-semibold text-gray-900 dark:text-white">🛣️ Route – {userName}</h3>
          <div className="flex items-center gap-2">
            <input
              type="date"
              value={date}
              max={todayIST()}
              onChange={e => e.target.value && setDate(e.target.value)}
              className="border border-gray-300 dark:border-gray-600 rounded-lg px-2 py-1 text-sm dark:bg-gray-700 dark:text-white"
            />
            <button onClick={onClose} className="text-gray-500 hover:text-gray-800 dark:hover:text-white text-2xl leading-none px-2" aria-label="Close">
              ×
            </button>
          </div>
        </div>

        <div className="grid grid-cols-2 sm:grid-cols-4 gap-2 p-3 text-sm">
          <div className="bg-gray-50 dark:bg-gray-700 rounded p-2"><div className="text-xs text-gray-500 dark:text-gray-400">Distance</div><div className="font-semibold dark:text-white">{km.toFixed(1)} km</div></div>
          <div className="bg-gray-50 dark:bg-gray-700 rounded p-2"><div className="text-xs text-gray-500 dark:text-gray-400">First seen</div><div className="font-semibold dark:text-white">{first ? fmtTime(first.timestamp) : '–'}</div></div>
          <div className="bg-gray-50 dark:bg-gray-700 rounded p-2"><div className="text-xs text-gray-500 dark:text-gray-400">Last seen</div><div className="font-semibold dark:text-white">{last ? fmtTime(last.timestamp) : '–'}</div></div>
          <div className="bg-gray-50 dark:bg-gray-700 rounded p-2"><div className="text-xs text-gray-500 dark:text-gray-400">Points / Stops</div><div className="font-semibold dark:text-white">{clean.length} / {stops.length}</div></div>
        </div>

        <div className="relative mx-3 mb-3">
          <RouteMap segments={segments} stops={stops} first={first} last={last} focus={focus} />
          {(loading || error || (!clean.length && !loading)) && (
            <div className="absolute inset-0 flex items-center justify-center bg-white/70 dark:bg-gray-800/70 rounded-lg z-[1000] text-sm text-gray-700 dark:text-gray-200">
              {loading ? 'Loading route…' : error ? error : 'No location points recorded for this day.'}
            </div>
          )}
        </div>

        {hasGaps && (
          <p className="px-3 pb-3 text-xs text-gray-600 dark:text-gray-300">
            Dashed grey line: no location was recorded there, so the actual road is not known.
          </p>
        )}

        {stops.length > 0 && (
          <div className="px-3 pb-3 max-h-40 overflow-y-auto">
            <div className="text-xs font-semibold text-gray-500 dark:text-gray-400 uppercase mb-1">Stops (≥ {STOP_MIN_MINUTES} min)</div>
            <ul className="text-sm divide-y divide-gray-100 dark:divide-gray-700">
              {stops.map((s, i) => (
                <li key={s.from} className="flex items-center justify-between py-1">
                  <button onClick={() => setFocus({ latitude: s.latitude, longitude: s.longitude })} className="text-left text-blue-600 dark:text-blue-400 hover:underline">
                    Stop {i + 1}: {fmtTime(s.from)} – {fmtTime(s.to)} ({fmtDuration(s.minutes)})
                  </button>
                  <a
                    href={`https://www.google.com/maps?q=${s.latitude},${s.longitude}`}
                    target="_blank"
                    rel="noreferrer"
                    className="text-green-600 dark:text-green-400 text-xs"
                  >
                    Google Maps ↗
                  </a>
                </li>
              ))}
            </ul>
          </div>
        )}
      </div>
    </div>
  );
};

export default UserRouteModal;
