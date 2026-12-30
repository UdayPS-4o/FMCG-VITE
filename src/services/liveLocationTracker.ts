import { Capacitor, CapacitorHttp, registerPlugin } from '@capacitor/core';
import type { BackgroundGeolocationPlugin } from '@capacitor-community/background-geolocation';
import constants from '../constants';
import { distanceM } from '../utils/routeTrack';

/**
 * App-wide live location tracker. Uses the best method the device has:
 *
 * 1. DutyTracker (Android app 1.1+): a native service that saves points on the
 *    phone and keeps running after the app is closed. This file only starts it.
 * 2. BackgroundGeolocation (older app): works while minimised, stops when the
 *    app is swiped away.
 * 3. Browser GPS: only works while the page is open.
 *
 * For 2 and 3, points are queued in localStorage until the server confirms them,
 * so a stretch without signal is filled in later. Tracking ends at midnight IST
 * and starts again with the next check-in.
 */

interface DutyTrackerStatus {
  active: boolean;
  locationOn: boolean;
  backgroundAllowed: boolean;
  batteryUnrestricted: boolean;
}

interface DutyTrackerPlugin {
  start(options: { url: string; token: string; userId: string; until: number }): Promise<DutyTrackerStatus>;
  stop(): Promise<void>;
  getStatus(): Promise<DutyTrackerStatus>;
  requestBackgroundPermission(): Promise<DutyTrackerStatus>;
  requestIgnoreBattery(): Promise<void>;
}

const BackgroundGeolocation = registerPlugin<BackgroundGeolocationPlugin>('BackgroundGeolocation');
const DutyTracker = registerPlugin<DutyTrackerPlugin>('DutyTracker');

const FLUSH_MS = 30_000;
const MIN_MOVE_M = 8;
const MAX_SAVE_GAP_MS = 60_000; // save at least this often when standing still
const BATCH = 200;
const MAX_QUEUE = 5_000;
const QUEUE_KEY = 'liveLocationQueue';
const SETUP_ASKED_KEY = 'dutyTrackerSetupAsked';
const IST_OFFSET_MS = 5.5 * 60 * 60 * 1000;
const DAY_MS = 24 * 60 * 60 * 1000;

type Fix = { latitude: number; longitude: number; accuracy: number; timestamp: string };
type QueuedFix = Fix & { userId: string };
type Source = 'background' | 'foreground';

const endOfDayIST = () => (Math.floor((Date.now() + IST_OFFSET_MS) / DAY_MS) + 1) * DAY_MS - IST_OFFSET_MS;

const readQueue = (): QueuedFix[] => {
  try {
    const queue = JSON.parse(localStorage.getItem(QUEUE_KEY) || '[]');
    return Array.isArray(queue) ? queue : [];
  } catch {
    return [];
  }
};

const writeQueue = (queue: QueuedFix[]) => {
  try {
    localStorage.setItem(QUEUE_KEY, JSON.stringify(queue.slice(-MAX_QUEUE)));
  } catch (e) {
    console.error('Could not save location points on this device:', e);
  }
};

class LiveLocationTracker {
  private running = false;
  private userId = '';
  private until = 0;
  private nativeWatcherId: string | null = null;
  private webWatchId: number | null = null;
  private flushId: ReturnType<typeof setInterval> | null = null;
  private lastSaved: Fix | null = null;
  private flushing = false;
  private source: Source = 'foreground';

  /** Safe to call again: a new check-in extends tracking to the end of that day. */
  async start(userId: string): Promise<void> {
    if (this.running && this.userId !== userId) await this.stop();
    this.userId = userId;
    this.until = endOfDayIST();

    if (await this.startDutyTracker()) return;
    if (this.running) return;
    this.running = true;

    const startedNative = Capacitor.isNativePlatform() && (await this.startNative());
    if (!this.running) {
      // stop() was called while we were starting
      await this.teardown();
      return;
    }
    if (!startedNative) this.startWeb();

    this.flushId = setInterval(() => {
      if (Date.now() < this.until) void this.flush();
      else void this.flush().then(() => this.stop());
    }, FLUSH_MS);
    window.addEventListener('online', this.flush);
    void this.flush();
  }

  async stop(): Promise<void> {
    this.running = false;
    if (Capacitor.isPluginAvailable('DutyTracker')) {
      try {
        await DutyTracker.stop();
      } catch (e) {
        console.error('Could not stop duty tracking:', e);
      }
    }
    await this.teardown();
  }

  private async startDutyTracker(): Promise<boolean> {
    if (!Capacitor.isPluginAvailable('DutyTracker')) return false;
    const token = localStorage.getItem('token');
    if (!token) return false;
    try {
      const status = await DutyTracker.start({
        url: `${constants.baseURL}/api/attendance/location/batch`,
        token,
        userId: this.userId,
        until: this.until,
      });
      void this.askForSetup(status);
      return true;
    } catch (e) {
      console.error('Duty tracking could not start:', e);
      return false;
    }
  }

  /** Two phone settings decide whether tracking survives; ask once a day until both are on. */
  private async askForSetup(status: DutyTrackerStatus): Promise<void> {
    const today = String(this.until);
    if (localStorage.getItem(SETUP_ASKED_KEY) === today) return;
    localStorage.setItem(SETUP_ASKED_KEY, today);
    try {
      if (!status.locationOn) {
        window.alert('Please turn on Location (GPS) on this phone.\n\nकृपया फ़ोन की लोकेशन (GPS) चालू करें।');
      }
      if (
        !status.backgroundAllowed &&
        window.confirm(
          'On the next screen choose "Allow all the time", so your duty route is recorded when the app is closed.\n\nअगली स्क्रीन पर "हर समय अनुमति दें" चुनें।'
        )
      ) {
        await DutyTracker.requestBackgroundPermission();
      }
      if (!status.batteryUnrestricted) await DutyTracker.requestIgnoreBattery();
    } catch (e) {
      console.warn('Location setup step failed:', e);
    }
  }

  private async teardown(): Promise<void> {
    if (this.flushId !== null) {
      clearInterval(this.flushId);
      this.flushId = null;
    }
    window.removeEventListener('online', this.flush);
    if (this.webWatchId !== null) {
      navigator.geolocation.clearWatch(this.webWatchId);
      this.webWatchId = null;
    }
    if (this.nativeWatcherId !== null) {
      const id = this.nativeWatcherId;
      this.nativeWatcherId = null;
      try {
        await BackgroundGeolocation.removeWatcher({ id });
      } catch (e) {
        console.warn('Failed to remove background location watcher:', e);
      }
    }
    this.lastSaved = null;
  }

  private async startNative(): Promise<boolean> {
    try {
      this.nativeWatcherId = await BackgroundGeolocation.addWatcher(
        {
          backgroundTitle: 'Ekta Enterprises',
          backgroundMessage: 'Sharing your live location with the office while on duty.',
          requestPermissions: true,
          stale: false,
          distanceFilter: 10,
        },
        (location, error) => {
          if (error) {
            if (error.code === 'NOT_AUTHORIZED') {
              if (window.confirm('Location permission is off. Live location cannot be shared with the office.\n\nOpen settings now?')) {
                void BackgroundGeolocation.openSettings();
              }
            }
            console.error('Background location error:', error);
            return;
          }
          if (!location) return;
          this.onFix({
            latitude: location.latitude,
            longitude: location.longitude,
            accuracy: location.accuracy,
            timestamp: new Date(location.time ?? Date.now()).toISOString(),
          });
        }
      );
      this.source = 'background';
      return true;
    } catch (e) {
      // Older APK built without the plugin → "not implemented"
      console.warn('Native background location unavailable, using browser GPS:', e);
      return false;
    }
  }

  private startWeb(): void {
    if (!navigator.geolocation) return;
    this.source = 'foreground';
    this.webWatchId = navigator.geolocation.watchPosition(
      (pos) =>
        this.onFix({
          latitude: pos.coords.latitude,
          longitude: pos.coords.longitude,
          accuracy: pos.coords.accuracy,
          timestamp: new Date(pos.timestamp).toISOString(),
        }),
      (err) => console.error('Live location watch error:', err),
      { enableHighAccuracy: true, timeout: 30_000, maximumAge: 0 }
    );
  }

  private onFix(fix: Fix): void {
    if (Date.now() >= this.until) return; // the flush timer ends tracking
    const last = this.lastSaved;
    if (last) {
      const elapsed = new Date(fix.timestamp).getTime() - new Date(last.timestamp).getTime();
      if (elapsed <= 0) return;
      if (elapsed < MAX_SAVE_GAP_MS && distanceM(last, fix) < MIN_MOVE_M) return;
    }
    this.lastSaved = fix;
    writeQueue([...readQueue(), { ...fix, userId: this.userId }]);
  }

  // Sends saved points, oldest first. With nothing to send it still tells the
  // server the phone is in contact, without repeating an old position.
  private flush = async (): Promise<void> => {
    const token = localStorage.getItem('token');
    if (this.flushing || !token || !this.userId) return;
    this.flushing = true;
    try {
      // Points left by another login on this phone can't be sent with this token
      writeQueue(readQueue().filter((p) => p.userId === this.userId));
      let batch: QueuedFix[];
      do {
        batch = readQueue().slice(0, BATCH);
        const points = batch.map((p) => ({
          latitude: p.latitude, longitude: p.longitude, accuracy: p.accuracy, timestamp: p.timestamp,
        }));
        const status = await this.post(token, { points, source: this.source });
        if (status < 200 || status >= 300) {
          console.error('Live location update failed:', status);
          return; // still queued, tried again on the next round
        }
        const sent = new Set(batch.map((p) => p.timestamp));
        writeQueue(readQueue().filter((p) => !sent.has(p.timestamp)));
      } while (batch.length === BATCH);
    } catch (e) {
      console.warn('No connection, location points kept on this device:', e);
    } finally {
      this.flushing = false;
    }
  };

  private async post(token: string, body: object): Promise<number> {
    const url = `${constants.baseURL}/api/attendance/location/batch`;
    const headers = { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` };
    // Android throttles WebView fetch() after ~5 minutes in the background
    if (Capacitor.isNativePlatform()) return (await CapacitorHttp.post({ url, headers, data: body })).status;
    return (await fetch(url, { method: 'POST', headers, body: JSON.stringify(body) })).status;
  }
}

const liveLocationTracker = new LiveLocationTracker();
export default liveLocationTracker;
