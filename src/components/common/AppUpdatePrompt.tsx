import React, { useCallback, useEffect, useRef, useState } from 'react';
import { Capacitor, registerPlugin, type PluginListenerHandle } from '@capacitor/core';
import constants from '../../constants';

interface Release {
  versionCode: number;
  versionName: string;
  sha256: string;
  size: number;
  notes: string;
  required: boolean;
  path: string;
}

interface AppUpdaterPlugin {
  getVersion(): Promise<{ versionCode: number }>;
  update(options: { url: string; sha256: string }): Promise<void>;
  addListener(event: 'progress', fn: (e: { percent: number }) => void): Promise<PluginListenerHandle>;
}

const AppUpdater = registerPlugin<AppUpdaterPlugin>('AppUpdater');
const ASK_AGAIN_MS = 4 * 60 * 60 * 1000;

type Phase = 'idle' | 'working' | 'browser' | 'failed' | 'notAllowed';

/** In the Android app only: asks staff to install a newer version when they open it. */
const AppUpdatePrompt: React.FC = () => {
  const [release, setRelease] = useState<Release | null>(null);
  const [phase, setPhase] = useState<Phase>('idle');
  const [percent, setPercent] = useState(0);
  const lastAsked = useRef(0);

  const check = useCallback(async () => {
    if (Date.now() - lastAsked.current < ASK_AGAIN_MS) return;
    lastAsked.current = Date.now();
    try {
      const res = await fetch(`${constants.baseURL}/api/app-update/latest`);
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      const latest: Release | null = (await res.json()).release;
      // Apps from before the updater existed can't tell their version, so they are always older
      const installed = Capacitor.isPluginAvailable('AppUpdater') ? (await AppUpdater.getVersion()).versionCode : 0;
      if (latest && latest.versionCode > installed) {
        setPhase('idle');
        setRelease(latest);
      }
    } catch (e) {
      lastAsked.current = 0; // no signal: try again next time the app is opened
      console.warn('App update check failed:', e);
    }
  }, []);

  useEffect(() => {
    if (Capacitor.getPlatform() !== 'android') return;
    void check();
    const onVisible = () => {
      if (document.visibilityState === 'visible') void check();
    };
    document.addEventListener('visibilitychange', onVisible);
    return () => document.removeEventListener('visibilitychange', onVisible);
  }, [check]);

  const update = async () => {
    if (!release) return;
    const url = constants.baseURL + release.path;
    if (!Capacitor.isPluginAvailable('AppUpdater')) {
      // The API is on another host than the page, so the old app opens this in the phone's browser
      setPhase('browser');
      window.location.href = url;
      return;
    }
    setPhase('working');
    setPercent(0);
    let listener: PluginListenerHandle | undefined;
    try {
      listener = await AppUpdater.addListener('progress', (e) => setPercent(e.percent));
      await AppUpdater.update({ url, sha256: release.sha256 });
      setPhase('idle'); // Android's own install screen is now open
    } catch (e) {
      console.error('App update failed:', e);
      setPhase((e as { code?: string }).code === 'NOT_ALLOWED' ? 'notAllowed' : 'failed');
    } finally {
      void listener?.remove();
    }
  };

  if (!release) return null;
  const working = phase === 'working';

  return (
    <div className="fixed inset-0 z-[200000] flex items-end sm:items-center justify-center bg-black/60 p-4" role="dialog" aria-modal="true" aria-labelledby="app-update-title">
      <div className="w-full max-w-sm rounded-2xl bg-white dark:bg-gray-800 p-5 text-gray-900 dark:text-white">
        <h2 id="app-update-title" className="text-lg font-semibold">New app version {release.versionName}</h2>
        <p className="mt-1 text-sm text-gray-600 dark:text-gray-300">
          Please update the app. ({Math.max(1, Math.round(release.size / 1024 / 1024))} MB)<br />कृपया ऐप अपडेट करें।
        </p>
        {release.notes && <p className="mt-3 text-sm whitespace-pre-line">{release.notes}</p>}

        {working && (
          <div className="mt-4">
            <div className="h-2 rounded-full bg-gray-200 dark:bg-gray-700 overflow-hidden">
              <div className="h-full bg-blue-600" style={{ width: `${percent}%` }} />
            </div>
            <p className="mt-1 text-sm">Downloading… {percent}%</p>
          </div>
        )}
        {phase === 'browser' && (
          <p className="mt-4 text-sm">
            When the download finishes, open the file and tap Install. If the phone asks, allow installs from the browser.
            If it says "App not installed", uninstall the old app first.
            <br />डाउनलोड पूरा होने पर फ़ाइल खोलें और Install दबाएं।
          </p>
        )}
        {phase === 'notAllowed' && (
          <p className="mt-4 text-sm text-red-700 dark:text-red-300">
            Turn on "Allow from this source" and try again.<br />"इस स्रोत से अनुमति दें" चालू करें।
          </p>
        )}
        {phase === 'failed' && (
          <p className="mt-4 text-sm text-red-700 dark:text-red-300">
            The update did not finish. Check the internet and try again.<br />इंटरनेट जांचें और फिर कोशिश करें।
          </p>
        )}

        <div className="mt-5 flex gap-3">
          {!release.required && !working && (
            <button onClick={() => setRelease(null)} className="flex-1 rounded-lg border border-gray-300 dark:border-gray-600 py-2.5 font-medium">
              Later
            </button>
          )}
          <button onClick={update} disabled={working} className="flex-1 rounded-lg bg-blue-600 py-2.5 font-medium text-white disabled:opacity-60">
            {phase === 'browser' ? 'Download again' : phase === 'idle' || working ? 'Update' : 'Try again'}
          </button>
        </div>
      </div>
    </div>
  );
};

export default AppUpdatePrompt;
