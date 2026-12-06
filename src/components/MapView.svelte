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
  import { convSpeed, fmtAlt, fmtDist, fmtSpeed, fmtTime, speedUnit } from '../lib/units';
  import { playback } from '../lib/playback.svelte';
  import { clipAt } from '../lib/clips';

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
    for (const t of trips) runs(t.points, t.points.length, t.id, features);
    return { type: 'FeatureCollection', features };
  }

  /** Append speed-banded runs for points[0..count) to `features`. */
  function runs(pts: TrackPoint[], count: number, tripId: number, features: GeoJSON.Feature[]) {
    let run: number[][] = [];
    let band = -1;
    const flush = () => {
      if (run.length > 1) {
        features.push({
          type: 'Feature',
          properties: { trip: tripId, speed: band * BAND + BAND / 2 },
          geometry: { type: 'LineString', coordinates: run },
        });
      }
    };
    for (let i = 0; i < count; i++) {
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
    map.addSource('played', { type: 'geojson', data: empty, tolerance: 0 });
    map.addSource('played-tip', { type: 'geojson', data: empty, tolerance: 0 });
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
    // the part already driven during playback, drawn over the dimmed full track
    for (const src of ['played', 'played-tip']) {
      map.addLayer({
        id: `${src}-casing`,
        type: 'line',
        source: src,
        layout: { 'line-cap': 'round', 'line-join': 'round' },
        paint: { 'line-color': casing, 'line-width': ['interpolate', ['linear'], ['zoom'], 5, 5, 14, 11] },
      });
      map.addLayer({
        id: `${src}-line`,
        type: 'line',
        source: src,
        layout: { 'line-cap': 'round', 'line-join': 'round' },
        paint: {
          'line-color': src === 'played' ? speedColor() : ['coalesce', ['get', 'color'], ramp[ramp.length - 1]],
          'line-width': ['interpolate', ['linear'], ['zoom'], 5, 3, 14, 7],
        },
      });
    }
    lastPlayedIndex = -1;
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
    const c = clipAt(app.clips, 'f', p.time) ?? app.clips.find((x) => p.time >= x.start && p.time < x.end);
    if (c) {
      const s = Math.max(0, (p.time - c.start) / 1000);
      line('Video', `${app.files[c.file]?.name} @ ${Math.floor(s / 60)}:${String(Math.floor(s % 60)).padStart(2, '0')}`);
    }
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
    const ro = new ResizeObserver(() => m.resize());
    ro.observe(container);
    m.once('remove', () => ro.disconnect());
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
      if (id === undefined) return;
      if (app.activeTrip?.id === id) {
        // jump the playhead to the clicked spot
        const trip = app.activeTrip;
        const { lng, lat } = e.lngLat;
        const k = Math.cos((lat * Math.PI) / 180);
        let best = 0;
        let bestD = Infinity;
        trip.points.forEach((p, i) => {
          const d = (p.lat - lat) ** 2 + ((p.lon - lng) * k) ** 2;
          if (d < bestD) {
            bestD = d;
            best = i;
          }
        });
        playback.seek(trip.points[best].time);
      } else {
        app.select(id);
      }
    });
    // dragging the map yourself turns off follow mode
    m.on('dragstart', (e) => {
      if ((e as { originalEvent?: Event }).originalEvent && playback.follow && playback.time !== null) playback.setFollow(false);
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
    map.setPaintProperty('played-line', 'line-color', expr);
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

  // ---------------------------------------------------------------------------
  // Playback: vehicle marker, driven-so-far overlay, follow camera

  let lastPlayedIndex = -1;
  let vehicle: maplibregl.Marker | null = null;
  let vehicleEl: HTMLDivElement | null = null;
  const sample = $derived(playback.sample);
  const exploring = $derived(sample !== null);

  function makeVehicle() {
    vehicleEl = document.createElement('div');
    vehicleEl.className = 'vehicle';
    vehicleEl.innerHTML =
      '<svg viewBox="0 0 32 32" width="32" height="32" aria-hidden="true"><circle cx="16" cy="16" r="14" fill="var(--accent)" stroke="white" stroke-width="2.5"/><path d="M16 7.5 22.5 23 16 19.5 9.5 23z" fill="white"/></svg>';
    return new maplibregl.Marker({ element: vehicleEl, rotationAlignment: 'map', pitchAlignment: 'map' });
  }

  // dim the full track while exploring so the driven part stands out
  $effect(() => {
    const on = exploring;
    if (!map || !loaded) return;
    map.setPaintProperty('track-line', 'line-opacity', on ? 0.3 : 1);
    map.setPaintProperty('track-casing', 'line-opacity', on ? 0.5 : 1);
  });

  $effect(() => {
    const s = sample;
    const trip = playback.trip;
    if (!map || !loaded) return;
    if (!s || !trip) {
      vehicle?.remove();
      vehicle = null;
      (map.getSource('played') as GeoJSONSource).setData(empty);
      (map.getSource('played-tip') as GeoJSONSource).setData(empty);
      lastPlayedIndex = -1;
      return;
    }
    // complete segments only change when we pass a recorded point
    if (s.index !== lastPlayedIndex) {
      lastPlayedIndex = s.index;
      const features: GeoJSON.Feature[] = [];
      runs(trip.points, s.index + 1, trip.id, features);
      (map.getSource('played') as GeoJSONSource).setData({ type: 'FeatureCollection', features });
    }
    // the partial segment from the last point to the car, every frame
    const a = trip.points[s.index];
    const next = trip.points[s.index + 1];
    const tip: GeoJSON.FeatureCollection =
      next && next.time - a.time <= 60_000
        ? {
            type: 'FeatureCollection',
            features: [{ type: 'Feature', properties: { speed: s.speed ?? 0 }, geometry: { type: 'LineString', coordinates: [[a.lon, a.lat], [s.lon, s.lat]] } }],
          }
        : empty;
    (map.getSource('played-tip') as GeoJSONSource).setData(tip);
    map.setPaintProperty('played-tip-line', 'line-color', speedColorFor(s.speed ?? 0));

    vehicle ??= makeVehicle().setLngLat([s.lon, s.lat]).addTo(map);
    vehicle.setLngLat([s.lon, s.lat]).setRotation(s.heading);

    if (playback.follow) {
      const pt = map.project([s.lon, s.lat]);
      const { clientWidth: w, clientHeight: h } = container;
      // only move the camera if the car nears the edge (smooth) or when following tightly while playing
      if (playback.playing) map.jumpTo({ center: [s.lon, s.lat] });
      else if (pt.x < w * 0.15 || pt.x > w * 0.85 || pt.y < h * 0.15 || pt.y > h * 0.85) map.easeTo({ center: [s.lon, s.lat], duration: 300 });
    }
  });

  /** Same ramp as the expression, evaluated in JS for the single tip segment. */
  function speedColorFor(v: number): string {
    const f = Math.min(1, Math.max(0, v / speedMax)) * (ramp.length - 1);
    const i = Math.min(ramp.length - 2, Math.floor(f));
    const mix = (a: string, b: string, t: number) => {
      const pa = [1, 3, 5].map((k) => parseInt(a.slice(k, k + 2), 16));
      const pb = [1, 3, 5].map((k) => parseInt(b.slice(k, k + 2), 16));
      return '#' + pa.map((x, j) => Math.round(x + (pb[j] - x) * t).toString(16).padStart(2, '0')).join('');
    };
    return mix(ramp[i], ramp[i + 1], f - i);
  }

  // zoom in a bit when playback starts from the overview
  let wasPlaying = false;
  $effect(() => {
    const p = playback.playing;
    if (p && !wasPlaying && map && playback.follow && map.getZoom() < 14.5 && sample) {
      map.easeTo({ center: [sample.lon, sample.lat], zoom: 15, duration: 700 });
    }
    wasPlaying = p;
  });

  const COMPASS = ['N', 'NE', 'E', 'SE', 'S', 'SW', 'W', 'NW'];
  const compass = (deg: number) => COMPASS[Math.round(deg / 45) % 8];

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

  {#if sample}
    <div class="hud" aria-live="off">
      <div class="hud-speed">
        <span class="big tabular">{sample.speed === undefined ? '–' : Math.round(convSpeed(sample.speed, app.units))}</span>
        <span class="unit">{speedUnit(app.units)}</span>
      </div>
      <dl>
        <div><dt>Heading</dt><dd class="tabular"><span class="needle" style="transform: rotate({sample.heading}deg)">↑</span> {compass(sample.heading)}</dd></div>
        {#if sample.alt !== undefined}<div><dt>Altitude</dt><dd class="tabular">{fmtAlt(sample.alt, app.units)}</dd></div>{/if}
        <div><dt>Distance</dt><dd class="tabular">{fmtDist(sample.distance, app.units)}</dd></div>
        <div><dt>Time</dt><dd class="tabular">{fmtTime(sample.time)}</dd></div>
      </dl>
      <button class="hud-close" onclick={() => playback.stop()} aria-label="Exit trip replay" title="Exit replay"><span aria-hidden="true">×</span></button>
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
  .hud {
    position: absolute;
    top: 10px;
    left: 50%;
    transform: translateX(-50%);
    display: flex;
    align-items: center;
    gap: 14px;
    background: var(--surface-1);
    border: 1px solid var(--border);
    border-radius: 12px;
    box-shadow: var(--shadow);
    padding: 8px 34px 8px 14px;
    z-index: 2;
  }
  .hud-speed {
    display: grid;
    justify-items: center;
    line-height: 1;
    min-width: 54px;
  }
  .big {
    font-size: 30px;
    font-weight: 700;
    letter-spacing: -0.02em;
  }
  .unit {
    font-size: 11px;
    color: var(--ink-2);
    margin-top: 2px;
  }
  .hud dl {
    display: flex;
    gap: 14px;
    margin: 0;
  }
  .hud dt {
    font-size: 11px;
    color: var(--ink-2);
  }
  .hud dd {
    margin: 0;
    font-weight: 600;
    font-size: 13px;
    white-space: nowrap;
  }
  .needle {
    display: inline-block;
    color: var(--accent);
  }
  .hud-close {
    position: absolute;
    top: 4px;
    right: 4px;
    width: 24px;
    height: 24px;
    border: 0;
    border-radius: 6px;
    background: transparent;
    color: var(--ink-2);
    cursor: pointer;
    font-size: 18px;
    line-height: 1;
  }
  .hud-close:hover {
    background: var(--surface-2);
  }
  :global(.vehicle) {
    filter: drop-shadow(0 1px 3px rgba(0, 0, 0, 0.35));
    cursor: default;
  }
  @media (max-width: 640px) {
    .hud {
      top: auto;
      bottom: 36px;
      left: 10px;
      right: 10px;
      transform: none;
      gap: 10px;
    }
    .hud dl {
      gap: 10px;
      flex-wrap: wrap;
    }
    .hud dl div:last-child {
      display: none;
    }
    .legend {
      display: none;
    }
  }
  .styles {
    position: absolute;
    top: 10px;
    left: 10px;
    box-shadow: var(--shadow);
    font-size: 12px;
  }
</style>
