// Turns raw GPS points into the track shown on the route map.

export interface RoutePoint {
  latitude: number;
  longitude: number;
  accuracy: number | null;
  timestamp: string;
  source?: string;
}

export interface Stop {
  latitude: number;
  longitude: number;
  from: string;
  to: string;
  minutes: number;
}

export interface Segment {
  points: RoutePoint[];
  /** No points were recorded in between, so the road actually taken is unknown. */
  gap: boolean;
}

type LatLng = { latitude: number; longitude: number };

const MAX_ACCURACY_M = 100; // ignore very rough fixes
const MIN_STEP_M = 10; // smaller moves are GPS drift
const MAX_DRIFT_M = 40;
const MAX_SPEED_MPS = 42; // ~150 km/h; faster is a GPS jump
const GAP_MINUTES = 5;
const GAP_M = 200;
const STOP_RADIUS_M = 150;
export const STOP_MIN_MINUTES = 10;

export const distanceM = (a: LatLng, b: LatLng) => {
  const R = 6371000;
  const toRad = (d: number) => (d * Math.PI) / 180;
  const dLat = toRad(b.latitude - a.latitude);
  const dLon = toRad(b.longitude - a.longitude);
  const h = Math.sin(dLat / 2) ** 2 + Math.cos(toRad(a.latitude)) * Math.cos(toRad(b.latitude)) * Math.sin(dLon / 2) ** 2;
  return 2 * R * Math.asin(Math.sqrt(h));
};

const secondsBetween = (a: RoutePoint, b: RoutePoint) =>
  (new Date(b.timestamp).getTime() - new Date(a.timestamp).getTime()) / 1000;

const isJump = (a: RoutePoint, b: RoutePoint) =>
  distanceM(a, b) > MAX_ACCURACY_M && distanceM(a, b) / Math.max(secondsBetween(a, b), 1) > MAX_SPEED_MPS;

/** Points good enough to trust: accurate, and not a sudden jump away and back. */
export const usablePoints = (raw: RoutePoint[]): RoutePoint[] => {
  const accurate = raw.filter((p) => p.accuracy == null || p.accuracy <= MAX_ACCURACY_M);
  return accurate.filter((p, i) => {
    const prev = accurate[i - 1];
    const next = accurate[i + 1];
    return !(prev && next && isJump(prev, p) && isJump(p, next));
  });
};

/** Drops the wobble a phone records while standing still. */
const withoutDrift = (points: RoutePoint[]): RoutePoint[] => {
  const kept: RoutePoint[] = [];
  for (const p of points) {
    const last = kept[kept.length - 1];
    if (!last || distanceM(last, p) >= Math.max(MIN_STEP_M, Math.min(p.accuracy ?? 0, MAX_DRIFT_M))) kept.push(p);
  }
  return kept;
};

/** The track split into recorded stretches and gaps. */
export const buildSegments = (points: RoutePoint[]): Segment[] => {
  // A pause in one place is not a gap: compare with the last point heard, not the last one drawn
  const heardBefore = new Map(points.map((p, i) => [p, points[i - 1]]));
  const segments: Segment[] = [];
  let current: RoutePoint[] = [];
  for (const p of withoutDrift(points)) {
    const last = current[current.length - 1];
    const heard = heardBefore.get(p);
    if (last && heard && secondsBetween(heard, p) > GAP_MINUTES * 60 && distanceM(heard, p) > GAP_M) {
      if (current.length > 1) segments.push({ points: current, gap: false });
      segments.push({ points: [last, p], gap: true });
      current = [p];
    } else {
      current.push(p);
    }
  }
  if (current.length > 1) segments.push({ points: current, gap: false });
  return segments;
};

export const lengthM = (points: RoutePoint[]) =>
  points.reduce((sum, p, i) => (i ? sum + distanceM(points[i - 1], p) : 0), 0);

/** Consecutive points that stay within STOP_RADIUS_M for STOP_MIN_MINUTES or more. */
export const findStops = (points: RoutePoint[]): Stop[] => {
  const stops: Stop[] = [];
  let i = 0;
  while (i < points.length) {
    const anchor = points[i];
    let j = i + 1;
    while (j < points.length && distanceM(anchor, points[j]) <= STOP_RADIUS_M) j++;
    const last = points[j - 1];
    const minutes = secondsBetween(anchor, last) / 60;
    if (minutes >= STOP_MIN_MINUTES) {
      stops.push({ latitude: anchor.latitude, longitude: anchor.longitude, from: anchor.timestamp, to: last.timestamp, minutes });
      i = j;
    } else {
      i++;
    }
  }
  return stops;
};
