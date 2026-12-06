<script lang="ts">
  import * as maplibregl from 'maplibre-gl';
  import type { GeoJSONSource, Map as MLMap } from 'maplibre-gl';
  import type * as GeoJSON from 'geojson';
  import workerUrl from 'maplibre-gl/dist/maplibre-gl-worker.mjs?worker&url';

  maplibregl.setWorkerUrl(workerUrl);
  import 'maplibre-gl/dist/maplibre-gl.css';
  import { onDestroy, onMount } from 'svelte';
  import { app } from '../lib/state.svelte';
  import { nearestByTime, type TrackPoint, type Trip } from '../lib/trips';
  import { convSpeed, fmtAlt, fmtSpeed, fmtTime, speedUnit } from '../lib/units';

  let { dark }: { dark: boolean } = $props();

  type StyleId = 'streets' | 'light' | 'dark';
  const STYLES: Record<StyleId, { url: string; label: string }> = {
    streets: { url: 'https://tiles.openfreemap.org/styles/liberty', label: 'Streets' },
    light: { url: 'https://tiles.openfreemap.org/styles/positron', label: 'Light' },
    dark: { url: 'https://tiles.openfreemap.org/styles/dark', label: 'Dark' },
  };
  let styleChoice = $state<StyleId | 'auto'>('auto');
  const styleId = $derived<StyleId>(styleChoice === 'auto' ? (dark ? 'dark' : 'streets') : styleChoice);
  const darkMap = $derived(styleId === 'dark');

  // Sequential blue ramp (dataviz reference palette); dark maps run it light-on-dark.
  const RAMP_LIGHT = ['#84b9f3', '#338ced', '#1b64be', '#0e3d7e'];
  const RAMP_DARK = ['#1757ac', '#2370cd', '#6aabf1', '#cce3fd'];
  const ramp = $derived(darkMap ? RAMP_DARK : RAMP_LIGHT);
  const casing = $derived(darkMap ? '#191919' : '#ffffff');

  let container: HTMLDivElement;
  let map: MLMap | null = null;
  let loaded = $state(false);
  let popup: maplibregl.Popup | null = null;
  let hoverFromMap = false;

  /** Speed range used for the color scale (km/h). */
  const speedMax = $derived.by(() => {
    const m = Math.max(0, ...app.visibleTrips.map((t) => t.maxSpeed));
    return m > 0 ? Math.max(30, Math.ceil(m / 10) * 10) : 120;
  });

  /** Speed band width for merging points into runs (km/h). */
  const BAND = 4;

  /**
   * Merge consecutive points into LineStrings of similar speed. One feature per
   * GPS fix would leave visible seams at every join.
   */
  function trackGeoJson(trips: Trip[]): GeoJSON.FeatureCollection {
    const features: GeoJSON.Feature[] = [];
    for (const t of trips) {
      const pts = t.points;
      let run: number[][] = [];
      let band = -1;
      const flush = () => {
        if (run.length > 1) {
          features.push({
            type: 'Feature',
            properties: { trip: t.id, speed: band * BAND + BAND / 2 },
            geometry: { type: 'LineString', coordinates: run },
          });
        }
      };
      for (let i = 0; i < pts.length; i++) {
        const p = pts[i];
        const prev = pts[i - 1];
        if (prev && p.time - prev.time > 60_000) {
          // don't bridge gaps in the recording
          flush();
          run = [];
          band = -1;
        }
        const b = Math.floor((p.speed ?? 0) / BAND);
        if (band === -1) band = b;
        run.push([p.lon, p.lat]);
        if (b !== band) {
          flush();
          run = [[p.lon, p.lat]];
          band = b;
        }
      }
      flush();
    }
    return { type: 'FeatureCollection', features };
  }

  function endpointsGeoJson(trips: Trip[]): GeoJSON.FeatureCollection {
    return {
      type: 'FeatureCollection',
      features: trips.flatMap((t) => {
        const a = t.points[0];
        const b = t.points[t.points.length - 1];
        return [
          { type: 'Feature', properties: { kind: 'start', trip: t.id }, geometry: { type: 'Point', coordinates: [a.lon, a.lat] } },
          { type: 'Feature', properties: { kind: 'end', trip: t.id }, geometry: { type: 'Point', coordinates: [b.lon, b.lat] } },
        ] as GeoJSON.Feature[];
      }),
    };
  }

  const empty: GeoJSON.FeatureCollection = { type: 'FeatureCollection', features: [] };

  function addLayers() {
    if (!map) return;
    map.addSource('track', { type: 'geojson', data: trackGeoJson(app.visibleTrips), tolerance: 0 });
    map.addSource('ends', { type: 'geojson', data: endpointsGeoJson(app.visibleTrips) });
    map.addSource('hover', { type: 'geojson', data: empty });
    map.addLayer({
      id: 'track-casing',
      type: 'line',
      source: 'track',
      layout: { 'line-cap': 'round', 'line-join': 'round' },
      paint: { 'line-color': casing, 'line-width': ['interpolate', ['linear'], ['zoom'], 5, 4, 14, 9] },
    });
    map.addLayer({
      id: 'track-line',
      type: 'line',
      source: 'track',
      layout: { 'line-cap': 'round', 'line-join': 'round' },
      paint: { 'line-color': speedColor(), 'line-width': ['interpolate', ['linear'], ['zoom'], 5, 2, 14, 5] },
    });
    map.addLayer({
      id: 'ends',
      type: 'circle',
      source: 'ends',
      paint: {
        'circle-radius': 6,
        'circle-color': ['case', ['==', ['get', 'kind'], 'start'], casing, darkMap ? '#efefef' : '#191919'],
        'circle-stroke-width': 2.5,
        'circle-stroke-color': darkMap ? '#efefef' : '#191919',
      },
    });
    map.addLayer({
      id: 'hover',
      type: 'circle',
      source: 'hover',
      paint: { 'circle-radius': 7, 'circle-color': '#f47230', 'circle-stroke-width': 2, 'circle-stroke-color': casing },
    });
  }

  function speedColor(): maplibregl.ExpressionSpecification {
    const stops = ramp.flatMap((c, i) => [(speedMax * i) / (ramp.length - 1), c]);
    return ['interpolate', ['linear'], ['get', 'speed'], ...stops] as maplibregl.ExpressionSpecification;
  }

  function fit() {
    if (!map) return;
    const trips = app.visibleTrips;
    if (!trips.length) return;
    const b = trips.reduce(
      (acc, t) => [Math.min(acc[0], t.bounds[0]), Math.min(acc[1], t.bounds[1]), Math.max(acc[2], t.bounds[2]), Math.max(acc[3], t.bounds[3])],
      [180, 90, -180, -90],
    );
    const narrow = container.clientWidth < 600;
    map.fitBounds(b as [number, number, number, number], {
      padding: narrow ? 32 : { top: 48, bottom: 48, left: 48, right: 48 },
      maxZoom: 16,
      duration: 600,
    });
  }

  function pointAtTime(t: number): TrackPoint | null {
    for (const trip of app.visibleTrips) {
      if (t >= trip.start - 1000 && t <= trip.end + 1000) return trip.points[nearestByTime(trip.points, t)];
    }
    return null;
  }

  function showHover(p: TrackPoint | null) {
    if (!map || !loaded) return;
    (map.getSource('hover') as GeoJSONSource | undefined)?.setData(
      p ? { type: 'Feature', properties: {}, geometry: { type: 'Point', coordinates: [p.lon, p.lat] } } : empty,
    );
    if (!p) {
      popup?.remove();
      return;
    }
    const el = document.createElement('div');
    const line = (label: string, value: string) => {
      const row = document.createElement('div');
      const k = document.createElement('span');
      k.style.color = 'var(--ink-2)';
      k.textContent = label + ' ';
      const v = document.createElement('strong');
      v.textContent = value;
      row.append(k, v);
      el.append(row);
    };
    line('', fmtTime(p.time));
    line('Speed', fmtSpeed(p.speed, app.units));
    if (p.alt !== undefined) line('Altitude', fmtAlt(p.alt, app.units));
    popup ??= new maplibregl.Popup({ closeButton: false, closeOnClick: false, offset: 14, className: 'hover-pop' });
    popup.setLngLat([p.lon, p.lat]).setDOMContent(el).addTo(map);
  }

  onMount(() => {
    const m = new maplibregl.Map({
      container,
      style: STYLES[styleId].url,
      center: [0, 20],
      zoom: 1.5,
      attributionControl: { compact: true },
    });
    map = m;
    m.addControl(new maplibregl.NavigationControl({ visualizePitch: true }), 'top-right');
    m.addControl(new maplibregl.ScaleControl({ unit: app.units === 'metric' ? 'metric' : 'imperial' }), 'bottom-right');
    m.on('style.load', () => {
      addLayers();
      loaded = true;
    });
    m.once('load', () => fit());

    m.on('mousemove', (e) => {
      if (!loaded) return;
      const r = 8;
      const feats = m.queryRenderedFeatures(
        [[e.point.x - r, e.point.y - r], [e.point.x + r, e.point.y + r]],
        { layers: ['track-line'] },
      );
      m.getCanvas().style.cursor = feats.length ? 'pointer' : '';
      if (!feats.length) {
        if (hoverFromMap) {
          hoverFromMap = false;
          app.hoverTime = null;
        }
        return;
      }
      // closest recorded point to the pointer within the hovered trip
      const tripId = feats[0].properties.trip as number;
      const trip = app.trips.find((t) => t.id === tripId);
      if (!trip) return;
      let best = 0;
      let bestD = Infinity;
      const { lng, lat } = e.lngLat;
      const k = Math.cos((lat * Math.PI) / 180);
      trip.points.forEach((p, i) => {
        const d = (p.lat - lat) ** 2 + ((p.lon - lng) * k) ** 2;
        if (d < bestD) {
          bestD = d;
          best = i;
        }
      });
      hoverFromMap = true;
      app.hoverTime = trip.points[best].time;
    });
    m.on('mouseout', () => {
      if (hoverFromMap) {
        hoverFromMap = false;
        app.hoverTime = null;
      }
    });
    m.on('click', 'track-line', (e) => {
      const id = e.features?.[0]?.properties?.trip as number | undefined;
      if (id !== undefined && app.selected !== id) app.select(id);
    });
  });

  onDestroy(() => {
    map?.remove();
    map = null;
  });

  // keep data in sync
  $effect(() => {
    const trips = app.visibleTrips;
    if (!map || !loaded) return;
    (map.getSource('track') as GeoJSONSource).setData(trackGeoJson(trips));
    (map.getSource('ends') as GeoJSONSource).setData(endpointsGeoJson(trips));
  });

  // colors depend on the speed range and map style
  $effect(() => {
    const expr = speedColor();
    if (!map || !loaded) return;
    map.setPaintProperty('track-line', 'line-color', expr);
  });

  // re-fit when asked
  $effect(() => {
    void app.fitToken;
    if (map && loaded) fit();
  });

  // hover marker
  $effect(() => {
    const t = app.hoverTime;
    showHover(t === null ? null : pointAtTime(t));
  });

  // style switching
  let currentStyle: StyleId | null = null;
  $effect(() => {
    const id = styleId;
    void casing;
    if (!map) return;
    if (currentStyle === null) {
      currentStyle = id;
      return;
    }
    if (currentStyle === id) return;
    currentStyle = id;
    loaded = false;
    map.setStyle(STYLES[id].url);
  });

  const legendStops = $derived(ramp.map((c, i) => `${c} ${(i / (ramp.length - 1)) * 100}%`).join(', '));
</script>

<div class="wrap">
  <div class="map" bind:this={container}></div>

  {#if app.visibleTrips.length}
    <div class="legend" aria-label="Track color shows speed">
      <span class="legend-title">Speed</span>
      <div class="bar" style="background: linear-gradient(90deg, {legendStops})"></div>
      <div class="ticks tabular">
        <span>0</span><span>{Math.round(convSpeed(speedMax / 2, app.units))}</span><span>{Math.round(convSpeed(speedMax, app.units))} {speedUnit(app.units)}</span>
      </div>
    </div>
  {/if}

  <div class="styles segmented" role="group" aria-label="Map style">
    {#each Object.entries(STYLES) as [id, s]}
      <button aria-pressed={styleId === id} onclick={() => (styleChoice = id as StyleId)}>{s.label}</button>
    {/each}
  </div>
</div>

<style>
  .wrap {
    position: relative;
    height: 100%;
    min-height: 240px;
  }
  .map {
    position: absolute;
    inset: 0;
  }
  .legend {
    position: absolute;
    left: 10px;
    bottom: 36px;
    background: var(--surface-1);
    border: 1px solid var(--border);
    border-radius: 8px;
    box-shadow: var(--shadow);
    padding: 8px 10px;
    width: 180px;
    font-size: 11px;
    color: var(--ink-2);
  }
  .legend-title {
    font-weight: 600;
    color: var(--ink);
  }
  .bar {
    height: 8px;
    border-radius: 4px;
    margin: 6px 0 4px;
  }
  .ticks {
    display: flex;
    justify-content: space-between;
  }
  .styles {
    position: absolute;
    top: 10px;
    left: 10px;
    box-shadow: var(--shadow);
    font-size: 12px;
  }
</style>
