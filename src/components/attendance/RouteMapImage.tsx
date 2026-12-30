import React, { useEffect, useRef, useState } from 'react';
import L from 'leaflet';
import 'leaflet/dist/leaflet.css';
import { fmtTime, GAP_COLOR, RouteMapProps, TRACK_COLOR } from './RouteMap';

/** Image-tile map for PCs without WebGL. */
const RouteMapImage: React.FC<RouteMapProps> = ({ segments, stops, first, last, focus }) => {
  const container = useRef<HTMLDivElement | null>(null);
  const [map, setMap] = useState<L.Map | null>(null);

  useEffect(() => {
    if (!container.current) return;
    const instance = L.map(container.current).setView([22.07, 79.54], 12);
    L.tileLayer('https://{s}.tile.openstreetmap.org/{z}/{x}/{y}.png', {
      maxZoom: 19,
      attribution: '&copy; OpenStreetMap contributors',
    }).addTo(instance);
    setMap(instance);
    return () => {
      setMap(null);
      instance.remove();
    };
  }, []);

  useEffect(() => {
    if (!map) return;
    const layer = L.layerGroup().addTo(map);
    segments.forEach((seg) =>
      L.polyline(seg.points.map((p) => [p.latitude, p.longitude] as L.LatLngTuple), seg.gap
        ? { color: GAP_COLOR, weight: 3, dashArray: '6 8' }
        : { color: TRACK_COLOR, weight: 5, opacity: 0.85 }
      ).addTo(layer));

    const add = (p: { latitude: number; longitude: number }, fill: string, border: string, title: string, detail: string) =>
      L.circleMarker([p.latitude, p.longitude], { radius: 8, color: border, fillColor: fill, fillOpacity: 1, weight: 2 })
        .bindPopup(`<b>${title}</b><br>${detail}`)
        .addTo(layer);
    stops.forEach((s, i) => add(s, '#fbbf24', '#f59e0b', `Stop ${i + 1}`, `${fmtTime(s.from)} – ${fmtTime(s.to)}`));
    if (first) add(first, '#22c55e', '#15803d', 'Start', fmtTime(first.timestamp));
    if (last) add(last, '#ef4444', '#b91c1c', 'Latest', fmtTime(last.timestamp));

    if (first && last) {
      const all = [first, last, ...segments.flatMap((seg) => seg.points)];
      map.fitBounds(L.latLngBounds(all.map((p) => [p.latitude, p.longitude] as L.LatLngTuple)), {
        padding: [30, 30],
        maxZoom: 17,
      });
    }
    return () => { layer.remove(); };
  }, [map, segments, stops, first, last]);

  useEffect(() => {
    if (map && focus) map.setView([focus.latitude, focus.longitude], 17);
  }, [map, focus]);

  return <div ref={container} style={{ width: '100%', height: '100%' }} />;
};

export default RouteMapImage;
