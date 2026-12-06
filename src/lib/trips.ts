/** Turn per-file GPS points into trips with stats. */
import type { GpsPoint } from './gps/types';

/** A point tagged with the file it came from. */
export interface TrackPoint extends GpsPoint {
  /** Index into the loaded file list. */
  file: number;
}

export interface Trip {
  id: number;
  points: TrackPoint[];
  start: number;
  end: number;
  /** metres */
  distance: number;
  /** Distance travelled up to each point (metres), same length as points. */
  cumDist: Float64Array;
  /** ms spent above 3 km/h */
  movingTime: number;
  /** km/h */
  maxSpeed: number;
  /** km/h, over moving time */
  avgSpeed: number;
  minAlt?: number;
  maxAlt?: number;
  /** Indices of files that contributed points. */
  files: number[];
  bounds: [west: number, south: number, east: number, north: number];
}

/** A gap longer than this starts a new trip. */
export const TRIP_GAP_MS = 10 * 60 * 1000;
/** Ignore jumps implying more than this speed (GPS glitches). */
const MAX_PLAUSIBLE_MPS = 120;

const R = 6371008.8;
const rad = (d: number) => (d * Math.PI) / 180;

export function haversine(a: { lat: number; lon: number }, b: { lat: number; lon: number }): number {
  const dLat = rad(b.lat - a.lat);
  const dLon = rad(b.lon - a.lon);
  const h = Math.sin(dLat / 2) ** 2 + Math.cos(rad(a.lat)) * Math.cos(rad(b.lat)) * Math.sin(dLon / 2) ** 2;
  return 2 * R * Math.asin(Math.min(1, Math.sqrt(h)));
}

/**
 * Merge points from all files, drop duplicates (front + rear cameras record
 * the same fixes), and split into trips at long gaps.
 */
export function buildTrips(points: TrackPoint[]): Trip[] {
  const timed = points.filter((p) => Number.isFinite(p.time)).sort((a, b) => a.time - b.time || a.file - b.file);
  const merged: TrackPoint[] = [];
  for (const p of timed) {
    const prev = merged[merged.length - 1];
    // same second from another camera/file → duplicate
    if (prev && Math.abs(p.time - prev.time) < 500 && haversine(p, prev) < 25) continue;
    merged.push(p);
  }

  const groups: TrackPoint[][] = [];
  for (const p of merged) {
    const g = groups[groups.length - 1];
    if (g && p.time - g[g.length - 1].time <= TRIP_GAP_MS) g.push(p);
    else groups.push([p]);
  }
  return groups.map((g, i) => summarize(i, g));
}

export function summarize(id: number, points: TrackPoint[]): Trip {
  let distance = 0;
  let movingTime = 0;
  let maxSpeed = 0;
  let minAlt = Infinity;
  let maxAlt = -Infinity;
  let w = Infinity, s = Infinity, e = -Infinity, n = -Infinity;
  const files = new Set<number>();
  const cumDist = new Float64Array(points.length);
  points.forEach((p, i) => {
    if (i > 0) cumDist[i] = distance;
    files.add(p.file);
    w = Math.min(w, p.lon);
    e = Math.max(e, p.lon);
    s = Math.min(s, p.lat);
    n = Math.max(n, p.lat);
    if (p.alt !== undefined && Number.isFinite(p.alt)) {
      minAlt = Math.min(minAlt, p.alt);
      maxAlt = Math.max(maxAlt, p.alt);
    }
    if (p.speed !== undefined && p.speed > maxSpeed) maxSpeed = p.speed;
    if (i === 0) return;
    const prev = points[i - 1];
    const dt = (p.time - prev.time) / 1000;
    const d = haversine(prev, p);
    if (dt > 0 && d / dt > MAX_PLAUSIBLE_MPS) return;
    distance += d;
    cumDist[i] = distance;
    const v = p.speed ?? (dt > 0 ? (d / dt) * 3.6 : 0);
    if (v > 3 && dt < 60) movingTime += dt * 1000;
  });
  return {
    id,
    points,
    start: points[0].time,
    end: points[points.length - 1].time,
    distance,
    cumDist,
    movingTime,
    maxSpeed,
    avgSpeed: movingTime > 0 ? distance / 1000 / (movingTime / 3_600_000) : 0,
    minAlt: Number.isFinite(minAlt) ? minAlt : undefined,
    maxAlt: Number.isFinite(maxAlt) ? maxAlt : undefined,
    files: [...files].sort((a, b) => a - b),
    bounds: [w, s, e, n],
  };
}

/** Binary search for the point closest in time. */
export function nearestByTime(points: TrackPoint[], t: number): number {
  let lo = 0;
  let hi = points.length - 1;
  while (lo < hi) {
    const mid = (lo + hi) >> 1;
    if (points[mid].time < t) lo = mid + 1;
    else hi = mid;
  }
  if (lo > 0 && Math.abs(points[lo - 1].time - t) < Math.abs(points[lo].time - t)) return lo - 1;
  return lo;
}

export function bearing(a: { lat: number; lon: number }, b: { lat: number; lon: number }): number {
  const y = Math.sin(rad(b.lon - a.lon)) * Math.cos(rad(b.lat));
  const x = Math.cos(rad(a.lat)) * Math.sin(rad(b.lat)) - Math.sin(rad(a.lat)) * Math.cos(rad(b.lat)) * Math.cos(rad(b.lon - a.lon));
  return ((Math.atan2(y, x) * 180) / Math.PI + 360) % 360;
}

/** Recording gaps longer than this are skipped during playback. */
export const PLAYBACK_GAP_MS = 60_000;

export interface Sample {
  time: number;
  lat: number;
  lon: number;
  speed?: number;
  alt?: number;
  /** degrees clockwise from north */
  heading: number;
  /** metres since the start of the trip */
  distance: number;
  /** index of the last recorded point at or before `time` */
  index: number;
}

const lerp = (a: number, b: number, f: number) => a + (b - a) * f;
const lerpOpt = (a: number | undefined, b: number | undefined, f: number) =>
  a === undefined ? b : b === undefined ? a : lerp(a, b, f);
function lerpAngle(a: number, b: number, f: number) {
  const d = ((b - a + 540) % 360) - 180;
  return (a + d * f + 360) % 360;
}

/** Heading at point i: recorded course, or the bearing to a nearby point. */
function headingAt(points: TrackPoint[], i: number): number {
  const p = points[i];
  if (p.heading !== undefined && (p.speed ?? 0) > 2) return p.heading;
  // when stopped, GPS course is noise: look for the next point that actually moved
  for (let j = i + 1; j < points.length && j < i + 30; j++) {
    if (haversine(p, points[j]) > 5) return bearing(p, points[j]);
  }
  for (let j = i - 1; j >= 0 && j > i - 30; j--) {
    if (haversine(points[j], p) > 5) return bearing(points[j], p);
  }
  return p.heading ?? 0;
}

/** Interpolated position along a trip at time t. */
export function sampleAt(trip: Trip, t: number): Sample {
  const pts = trip.points;
  if (t <= pts[0].time) return { ...pick(pts[0]), heading: headingAt(pts, 0), distance: 0, index: 0, time: pts[0].time };
  const last = pts.length - 1;
  if (t >= pts[last].time) return { ...pick(pts[last]), heading: headingAt(pts, last), distance: trip.cumDist[last], index: last, time: pts[last].time };
  let i = nearestByTime(pts, t);
  if (pts[i].time > t) i--;
  const a = pts[i];
  const b = pts[i + 1];
  const span = b.time - a.time;
  const f = span > 0 && span <= PLAYBACK_GAP_MS ? (t - a.time) / span : 0;
  return {
    time: t,
    lat: lerp(a.lat, b.lat, f),
    lon: lerp(a.lon, b.lon, f),
    speed: lerpOpt(a.speed, b.speed, f),
    alt: lerpOpt(a.alt, b.alt, f),
    heading: lerpAngle(headingAt(pts, i), headingAt(pts, i + 1), f),
    distance: lerp(trip.cumDist[i], trip.cumDist[i + 1], f),
    index: i,
  };
}

function pick(p: TrackPoint) {
  return { lat: p.lat, lon: p.lon, speed: p.speed, alt: p.alt };
}
