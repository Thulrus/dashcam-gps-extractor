/**
 * Local-only integration test: decodes every video under $DASHCAM_DIR and
 * compares the result point-by-point with ExifTool.
 *
 *   DASHCAM_DIR=./video npx vitest run test/exiftool-compare.test.ts
 *
 * Skipped when DASHCAM_DIR isn't set (e.g. in CI), so no footage is needed
 * in the repository.
 */
import { execFileSync } from 'node:child_process';
import { openSync, readSync, readdirSync, statSync, closeSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { extract } from '../src/lib/gps/extract';
import type { ByteSource } from '../src/lib/gps/bytes';

const dir = process.env.DASHCAM_DIR;
const VIDEO = /\.(ts|m2ts|mts|mp4|mov)$/i;

function walk(d: string): string[] {
  return readdirSync(d).flatMap((n) => {
    const p = join(d, n);
    return statSync(p).isDirectory() ? walk(p) : VIDEO.test(n) ? [p] : [];
  });
}

export function fileSource(path: string): ByteSource & { close(): void } {
  const fd = openSync(path, 'r');
  const size = statSync(path).size;
  return {
    size,
    async read(offset, length) {
      const n = Math.max(0, Math.min(length, size - offset));
      const buf = new Uint8Array(n);
      readSync(fd, buf, 0, n, offset);
      return buf;
    },
    close: () => closeSync(fd),
  };
}

function exiftoolPoints(path: string) {
  if (statSync(path).size === 0) return [];
  let out = '';
  try {
    out = execFileSync(
    'exiftool',
    ['-ee', '-n', '-q', '-q', '-p', '$gpsdatetime|$gpslatitude|$gpslongitude|$gpsspeed|$gpstrack|$gpsaltitude', path],
    { encoding: 'utf8', maxBuffer: 64 << 20 },
  );
  } catch (e) {
    // exiftool exits non-zero when nothing was printed (no GPS)
    out = String((e as { stdout?: string }).stdout ?? '');
  }
  return out
    .split('\n')
    .filter(Boolean)
    .map((l) => {
      const [t, lat, lon, spd, trk, alt] = l.split('|');
      const m = /^(\d{4}):(\d\d):(\d\d) (\d\d):(\d\d):(\d\d)/.exec(t)!;
      return {
        time: Date.UTC(+m[1], +m[2] - 1, +m[3], +m[4], +m[5], +m[6]),
        lat: +lat,
        lon: +lon,
        speed: +spd,
        heading: trk === '' ? undefined : +trk,
        alt: alt === '' ? undefined : +alt,
      };
    });
}

describe.skipIf(!dir)('matches ExifTool on local footage', () => {
  const files = dir ? walk(dir) : [];
  it.each(files)('%s', async (path) => {
    const src = fileSource(path);
    try {
      const ours = await extract(src);
      const ref = exiftoolPoints(path);
      // ExifTool doesn't de-duplicate; compare against its unique points
      const key = (p: { time: number; lat: number; lon: number }) => `${p.time}|${p.lat.toFixed(6)}|${p.lon.toFixed(6)}`;
      // (keep the first of any duplicates, like extract() does)
      const seen = new Set<string>();
      const refUnique = ref
        .filter((p) => !seen.has(key(p)) && !!seen.add(key(p)))
        .sort((a, b) => a.time - b.time);
      expect(ours.points.length).toBe(refUnique.length);
      ours.points.forEach((p, i) => {
        const r = refUnique[i];
        expect(p.time).toBe(r.time);
        expect(p.lat).toBeCloseTo(r.lat, 6);
        expect(p.lon).toBeCloseTo(r.lon, 6);
        expect(p.speed!).toBeCloseTo(r.speed, 3);
        if (r.heading !== undefined) expect(p.heading).toBeCloseTo(r.heading, 3);
        if (r.alt !== undefined) expect(p.alt).toBeCloseTo(r.alt, 3);
      });
    } finally {
      src.close();
    }
  }, 60_000);
});
