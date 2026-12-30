import React, { lazy, Suspense } from 'react';
import type { RoutePoint, Segment, Stop } from '../../utils/routeTrack';

export interface RouteMapProps {
  segments: Segment[];
  stops: Stop[];
  first?: RoutePoint;
  last?: RoutePoint;
  /** Move the map here when it changes. */
  focus: { latitude: number; longitude: number } | null;
}

export const fmtTime = (iso: string) => new Date(iso).toLocaleTimeString('en-IN', { hour: '2-digit', minute: '2-digit' });

export const TRACK_COLOR = '#2563eb';
export const GAP_COLOR = '#6b7280';

// OpenFreeMap is drawn by the graphics card (WebGL). Some PCs, such as ones used
// over Remote Desktop, don't have it, so they get the plain image map instead.
const hasWebGL = () => {
  try {
    return !!document.createElement('canvas').getContext('webgl2');
  } catch {
    return false;
  }
};

const MapView = lazy(() => (hasWebGL() ? import('./RouteMapVector') : import('./RouteMapImage')));

const RouteMap: React.FC<RouteMapProps> = (props) => (
  <div className="rounded-lg overflow-hidden" style={{ height: '55vh', minHeight: 280 }}>
    <Suspense fallback={null}>
      <MapView {...props} />
    </Suspense>
  </div>
);

export default RouteMap;
