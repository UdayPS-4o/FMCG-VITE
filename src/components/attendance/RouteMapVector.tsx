import React, { useEffect, useRef, useState } from 'react';
import maplibregl from 'maplibre-gl';
import 'maplibre-gl/dist/maplibre-gl.css';
import { fmtTime, GAP_COLOR, RouteMapProps, TRACK_COLOR } from './RouteMap';

const STYLE_URL = 'https://tiles.openfreemap.org/styles/liberty';

const dot = (color: string, border: string, size: number) => {
  const el = document.createElement('div');
  Object.assign(el.style, {
    width: `${size}px`, height: `${size}px`, borderRadius: '50%',
    background: color, border: `2px solid ${border}`, cursor: 'pointer',
  });
  return el;
};

const RouteMapVector: React.FC<RouteMapProps> = ({ segments, stops, first, last, focus }) => {
  const container = useRef<HTMLDivElement | null>(null);
  const [map, setMap] = useState<maplibregl.Map | null>(null);

  useEffect(() => {
    if (!container.current) return;
    const instance = new maplibregl.Map({
      container: container.current,
      style: STYLE_URL,
      center: [79.54, 22.07],
      zoom: 12,
      maxZoom: 20,
    });
    instance.addControl(new maplibregl.NavigationControl(), 'top-left');
    instance.addControl(new maplibregl.ScaleControl(), 'bottom-left');
    instance.on('load', () => {
      instance.addSource('route', { type: 'geojson', data: { type: 'FeatureCollection', features: [] } });
      const layout = { 'line-join': 'round', 'line-cap': 'round' } as const;
      instance.addLayer({
        id: 'route-gap', type: 'line', source: 'route', filter: ['==', ['get', 'gap'], true],
        paint: { 'line-color': GAP_COLOR, 'line-width': 3, 'line-dasharray': [2, 2] },
      });
      instance.addLayer({
        id: 'route-line', type: 'line', source: 'route', filter: ['==', ['get', 'gap'], false], layout,
        paint: { 'line-color': TRACK_COLOR, 'line-width': 5, 'line-opacity': 0.85 },
      });
      setMap(instance);
    });
    return () => {
      setMap(null);
      instance.remove();
    };
  }, []);

  useEffect(() => {
    if (!map) return;
    map.getSource<maplibregl.GeoJSONSource>('route')?.setData({
      type: 'FeatureCollection',
      features: segments.map((seg) => ({
        type: 'Feature',
        properties: { gap: seg.gap },
        geometry: { type: 'LineString', coordinates: seg.points.map((p) => [p.longitude, p.latitude]) },
      })),
    });

    const markers: maplibregl.Marker[] = [];
    const add = (p: { latitude: number; longitude: number }, el: HTMLElement, title: string, detail: string) => {
      const text = document.createElement('div');
      const heading = document.createElement('b');
      heading.textContent = title;
      text.append(heading, document.createElement('br'), detail);
      text.style.color = '#111827';
      markers.push(
        new maplibregl.Marker({ element: el })
          .setLngLat([p.longitude, p.latitude])
          .setPopup(new maplibregl.Popup({ offset: 12 }).setDOMContent(text))
          .addTo(map)
      );
    };
    stops.forEach((s, i) =>
      add(s, dot('#fbbf24', '#f59e0b', 16), `Stop ${i + 1}`, `${fmtTime(s.from)} – ${fmtTime(s.to)}`));
    if (first) add(first, dot('#22c55e', '#15803d', 18), 'Start', fmtTime(first.timestamp));
    if (last) add(last, dot('#ef4444', '#b91c1c', 18), 'Latest', fmtTime(last.timestamp));

    if (first && last) {
      const bounds = new maplibregl.LngLatBounds();
      segments.forEach((seg) => seg.points.forEach((p) => bounds.extend([p.longitude, p.latitude])));
      [first, last].forEach((p) => bounds.extend([p.longitude, p.latitude]));
      map.fitBounds(bounds, { padding: 40, maxZoom: 17, duration: 0 });
    }
    return () => markers.forEach((m) => m.remove());
  }, [map, segments, stops, first, last]);

  useEffect(() => {
    if (map && focus) map.easeTo({ center: [focus.longitude, focus.latitude], zoom: 17 });
  }, [map, focus]);

  return <div ref={container} style={{ width: '100%', height: '100%' }} />;
};

export default RouteMapVector;
