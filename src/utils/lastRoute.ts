// Remembers the last in-app page so that when iOS/Android relaunches the
// home-screen web app (it restarts at "/" after being suspended a while),
// the user lands back where they left off instead of the default page.

const KEY = 'lastRoute';
const MAX_AGE_MS = 7 * 24 * 60 * 60 * 1000; // ignore after a week

const EXCLUDED = ['/', '/login', '/signin', '/signup', '/push-notifications'];

export const saveLastRoute = (userId: number | string | undefined, path: string) => {
  if (userId === undefined || userId === null) return;
  const pathname = path.split('?')[0];
  if (EXCLUDED.includes(pathname)) return;
  try {
    localStorage.setItem(KEY, JSON.stringify({ userId: String(userId), path, ts: Date.now() }));
  } catch {
    /* storage full / private mode */
  }
};

export const getLastRoute = (userId: number | string | undefined): string | null => {
  if (userId === undefined || userId === null) return null;
  try {
    const raw = localStorage.getItem(KEY);
    if (!raw) return null;
    const data = JSON.parse(raw);
    if (String(data.userId) !== String(userId)) return null;
    if (!data.path || Date.now() - (data.ts || 0) > MAX_AGE_MS) return null;
    return data.path;
  } catch {
    return null;
  }
};

export const clearLastRoute = () => {
  try {
    localStorage.removeItem(KEY);
  } catch {
    /* ignore */
  }
};
