/**
 * Clips: where each video file sits on the GPS timeline, per camera.
 */
import type { GpsPoint } from './gps/types';

export interface FileTiming {
  name: string;
  path: string;
  /** Points decoded from this file (with videoTime when known). */
  points: GpsPoint[];
  /** Video duration in seconds, if known. */
  duration?: number;
  container: string;
}

export interface Clip {
  /** Index into the loaded file list. */
  file: number;
  /** Camera key, e.g. "front" / "rear" (files from the same camera share it). */
  camera: string;
  /** GPS (UTC) time of video time 0, ms. */
  start: number;
  /** GPS time of the end of the video, ms. */
  end: number;
  /** True if placed using the camera clock instead of GPS (no GPS in the file). */
  estimated: boolean;
}

export interface Camera {
  key: string;
  label: string;
}

const LABELS: Record<string, string> = { f: 'Front', r: 'Rear', i: 'Interior', b: 'Back', s: 'Side' };

/** Camera key from a file name: the letter before the extension in names like 20240101_120000F.MP4. */
export function cameraOf(path: string): Camera {
  const name = path.split('/').pop() ?? path;
  const m = /\d[_-]?([A-Za-z])\.[A-Za-z0-9]+$/.exec(name);
  if (m) {
    const k = m[1].toLowerCase();
    return { key: k, label: LABELS[k] ?? `Camera ${m[1].toUpperCase()}` };
  }
  // otherwise group by folder
  const dir = path.includes('/') ? path.slice(0, path.lastIndexOf('/')) : '';
  return { key: `dir:${dir}`, label: dir ? dir.split('/').pop()! : 'Camera' };
}

/** Camera clock time from names like 20261204_152740F.ts or 2024_0101_120000_001F.MP4 (as if UTC), ms. */
export function filenameTime(path: string): number | undefined {
  const name = path.split('/').pop() ?? path;
  const m = /(20\d\d)[_-]?(\d\d)[_-]?(\d\d)[_-]?(\d\d)[_-]?(\d\d)[_-]?(\d\d)/.exec(name);
  if (!m) return undefined;
  const t = Date.UTC(+m[1], +m[2] - 1, +m[3], +m[4], +m[5], +m[6]);
  return Number.isFinite(t) ? t : undefined;
}

const median = (xs: number[]) => {
  const s = [...xs].sort((a, b) => a - b);
  return s[s.length >> 1];
};

/** Place every video file on the GPS timeline. */
export function buildClips(files: (FileTiming | undefined)[]): Clip[] {
  const clips: Clip[] = [];
  const clockOffsets: number[] = [];

  files.forEach((f, i) => {
    if (!f || !f.points.length) return;
    const timed = f.points.filter((p) => p.videoTime !== undefined && Number.isFinite(p.time));
    let start: number;
    if (timed.length) {
      start = median(timed.map((p) => p.time - p.videoTime! * 1000));
    } else {
      // no video timing: assume the first fix is at the start of the file
      start = Math.min(...f.points.map((p) => p.time).filter(Number.isFinite));
    }
    const lastFix = Math.max(...f.points.map((p) => p.time).filter(Number.isFinite));
    const end = f.duration ? start + f.duration * 1000 : lastFix + 1000;
    clips.push({ file: i, camera: cameraOf(f.path).key, start, end, estimated: false });
    const ft = filenameTime(f.path);
    if (ft !== undefined) clockOffsets.push(start - ft);
  });

  // Files without GPS (e.g. before the first satellite fix): use the camera
  // clock in the file name, corrected by how far off it was in the other files.
  if (clockOffsets.length) {
    const offset = median(clockOffsets);
    files.forEach((f, i) => {
      if (!f || f.points.length || !f.duration) return;
      const ft = filenameTime(f.path);
      if (ft === undefined) return;
      const start = ft + offset;
      clips.push({ file: i, camera: cameraOf(f.path).key, start, end: start + f.duration * 1000, estimated: true });
    });
  }
  return clips.sort((a, b) => a.start - b.start || a.camera.localeCompare(b.camera));
}

/** The clip of `camera` showing time t (latest-starting one if clips overlap). */
export function clipAt(clips: Clip[], camera: string, t: number): Clip | undefined {
  let best: Clip | undefined;
  for (const c of clips) {
    if (c.camera !== camera || t < c.start || t >= c.end) continue;
    if (!best || c.start > best.start) best = c;
  }
  return best;
}

/** Cameras that have clips overlapping [from, to], in a stable order (front first). */
export function camerasIn(clips: Clip[], from: number, to: number, paths: string[]): Camera[] {
  const seen = new Map<string, Camera>();
  for (const c of clips) {
    if (c.end < from || c.start > to || seen.has(c.camera)) continue;
    seen.set(c.camera, cameraOf(paths[c.file]));
  }
  const order = ['f', 'r', 'i', 'b', 's'];
  return [...seen.values()].sort((a, b) => {
    const ia = order.indexOf(a.key);
    const ib = order.indexOf(b.key);
    return (ia < 0 ? 99 : ia) - (ib < 0 ? 99 : ib) || a.label.localeCompare(b.label);
  });
}
