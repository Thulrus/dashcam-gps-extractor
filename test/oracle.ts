/** Optional ExifTool cross-check for synthetic fixtures. */
import { execFileSync } from 'node:child_process';
import { mkdtempSync, writeFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

export const hasExiftool = (() => {
  try {
    const v = parseFloat(execFileSync('exiftool', ['-ver'], { encoding: 'utf8' }));
    return v >= 13.5; // need a recent version for all LigoGPS variants
  } catch {
    return false;
  }
})();

export interface RefPoint {
  time: number;
  lat: number;
  lon: number;
  speed?: number;
}

/** Run exiftool -ee on bytes written to a temp file. */
export function exiftoolOn(bytes: Uint8Array, ext: string, extraArgs: string[] = []): RefPoint[] {
  const dir = mkdtempSync(join(tmpdir(), 'dgps-'));
  const path = join(dir, `fixture.${ext}`);
  try {
    writeFileSync(path, bytes);
    let out = '';
    try {
      out = execFileSync(
        'exiftool',
        ['-ee', '-n', '-q', '-q', ...extraArgs, '-p', '$gpsdatetime|$gpslatitude|$gpslongitude|$gpsspeed', path],
        { encoding: 'utf8' },
      );
    } catch (e) {
      out = String((e as { stdout?: string }).stdout ?? '');
    }
    return out
      .split('\n')
      .filter(Boolean)
      .map((l) => {
        const [t, lat, lon, spd] = l.split('|');
        const m = /^(\d{4}):(\d\d):(\d\d) (\d\d):(\d\d):(\d\d)/.exec(t);
        return {
          time: m ? Date.UTC(+m[1], +m[2] - 1, +m[3], +m[4], +m[5], +m[6]) : NaN,
          lat: +lat,
          lon: +lon,
          speed: spd === '' ? undefined : +spd,
        };
      });
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}
