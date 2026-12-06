import { describe, expect, it } from 'vitest';
import { arraySource } from '../src/lib/gps/bytes';
import { extract } from '../src/lib/gps/extract';
import type { GpsPoint } from '../src/lib/gps/types';
import {
  PLACES,
  atom,
  be32,
  buildMp4,
  buildTs,
  cat,
  drive,
  enc,
  ligoBlock,
  ligoCipherRecord,
  ligoEncryptedRecord,
  ligoPlainRecord,
  ligoText,
  ligoTime,
  makeCipher,
  pad,
  type TruthPoint,
} from './fixtures/builders';
import { exiftoolOn, hasExiftool } from './oracle';

function expectMatches(points: GpsPoint[], truth: TruthPoint[], opts: { speed?: boolean; extras?: boolean } = {}) {
  expect(points.length).toBe(truth.length);
  points.forEach((p, i) => {
    const t = truth[i];
    expect(p.time).toBe(t.time);
    expect(p.lat).toBeCloseTo(t.lat, 5);
    expect(p.lon).toBeCloseTo(t.lon, 5);
    if (opts.speed !== false) expect(p.speed!).toBeCloseTo(t.speed, 2);
    if (opts.extras) {
      expect(p.heading).toBeCloseTo(t.heading, 3);
      expect(p.alt).toBeCloseTo(t.alt, 3);
    }
  });
}

function crossCheck(bytes: Uint8Array, ext: string, points: GpsPoint[]) {
  if (!hasExiftool) return;
  const ref = exiftoolOn(bytes, ext);
  // Every point ExifTool finds must match ours. We may find more: see the
  // cipher test, where ExifTool drops records that look accidentally encrypted.
  expect(ref.length).toBeGreaterThan(0);
  expect(points.length).toBeGreaterThanOrEqual(ref.length);
  for (const r of ref) {
    const p = points.find((q) => q.time === r.time);
    expect(p, `point at ${new Date(r.time).toISOString()}`).toBeDefined();
    expect(p!.lat).toBeCloseTo(r.lat, 6);
    expect(p!.lon).toBeCloseTo(r.lon, 6);
    if (r.speed !== undefined) expect(p!.speed!).toBeCloseTo(r.speed, 3);
  }
}

describe.each(Object.entries(PLACES))('LigoGPS in the %s', (_name, [lat, lon]) => {
  const truth = drive(lat, lon);

  it('decodes encrypted records in an MPEG-TS stream (.ts)', async () => {
    const file = buildTs(truth.map((p, i) => ligoBlock([ligoEncryptedRecord(i, ligoText(p))])));
    const res = await extract(arraySource(file));
    expect(res.container).toBe('mpeg-ts');
    expect(res.formats).toEqual(['LigoGPS']);
    expectMatches(res.points, truth, { extras: true });
    expect(res.points[0].accel).toEqual([0.01, -0.03, 0.98]);
    crossCheck(file, 'ts', res.points);
  });

  it('decodes encrypted records in a 192-byte-packet stream (.m2ts)', async () => {
    const file = buildTs(truth.map((p, i) => ligoBlock([ligoEncryptedRecord(i, ligoText(p))])), 192);
    const res = await extract(arraySource(file));
    expectMatches(res.points, truth, { extras: true });
    crossCheck(file, 'm2ts', res.points);
  });

  it('handles several records per PES spanning TS packets', async () => {
    const recs = truth.map((p, i) => ligoEncryptedRecord(i, ligoText(p)));
    const file = buildTs([ligoBlock(recs.slice(0, 7)), ligoBlock(recs.slice(7))]);
    const res = await extract(arraySource(file));
    expectMatches(res.points, truth, { extras: true });
  });

  it('decodes fuzzed encrypted records in an MP4 skip atom', async () => {
    const recs = truth.map((p, i) => ligoEncryptedRecord(i, ligoText(p, { fuzzed: true, speedUnit: 'fuzzknots' })));
    const file = buildMp4(atom('skip', ligoBlock(recs)));
    const res = await extract(arraySource(file));
    expect(res.container).toBe('mp4');
    expectMatches(res.points, truth, { extras: true });
    crossCheck(file, 'mp4', res.points);
  });

  it('honours the "not fuzzed" header flag in MP4', async () => {
    const recs = truth.map((p, i) => ligoEncryptedRecord(i, ligoText(p)));
    const file = buildMp4(atom('skip', ligoBlock(recs, 0x01)));
    const res = await extract(arraySource(file));
    expectMatches(res.points, truth, { extras: true });
    crossCheck(file, 'mp4', res.points);
  });

  it('decodes a "&&&&" trailer appended to a TS file', async () => {
    const recs = truth.map((p, i) => ligoEncryptedRecord(i, ligoText(p, { fuzzed: true, speedUnit: 'fuzzknots' })));
    const body = cat(be32(0), enc('skip'), ligoBlock(recs));
    const len = body.length + 8;
    const trailer = cat(body, enc('&&&&'), be32(len));
    const file = cat(buildTs([]), trailer);
    const res = await extract(arraySource(file));
    expectMatches(res.points, truth, { extras: true });
    crossCheck(file, 'ts', res.points);
  });

  it('decodes plaintext records (Redtiger style)', async () => {
    const recs = truth.map((p, i) => ligoPlainRecord(i, ligoText(p, { speedUnit: 'kph' })));
    const file = buildMp4(atom('skip', ligoBlock(recs)));
    const res = await extract(arraySource(file));
    expectMatches(res.points, truth, { extras: true });
    crossCheck(file, 'mp4', res.points);
  });

  it('learns the substitution cipher used by older firmware', async () => {
    const cipher = makeCipher(lat > 0 ? 11 : 29);
    // cipher firmware writes signed coordinates
    const text = (p: TruthPoint) =>
      ligoText(p, { fuzzed: true, speedUnit: 'fuzzknots' })
        .replace(/([NS]):/, (_m, r) => `${r}:${p.lat < 0 ? '-' : ''}`)
        .replace(/([EW]):/, (_m, r) => `${r}:${p.lon < 0 ? '-' : ''}`);
    const recs = truth.map((p, i) => ligoCipherRecord(i, text(p), cipher));
    const file = buildMp4(atom('skip', ligoBlock(recs)));
    const res = await extract(arraySource(file));
    expectMatches(res.points, truth);
    crossCheck(file, 'mp4', res.points);
  });

  it('decodes JSON records (Yada RoadCam style)', async () => {
    const z = (n: number) => String(n).padStart(2, '0');
    const recs = truth.map((p) => {
      const d = new Date(p.time);
      const json = {
        Hour: z(d.getUTCHours()), Minute: z(d.getUTCMinutes()), Second: z(d.getUTCSeconds()),
        Year: String(d.getUTCFullYear()), Month: z(d.getUTCMonth() + 1), Day: z(d.getUTCDate()),
        status: 'A', NS: p.lat < 0 ? 'S' : 'N', EW: p.lon < 0 ? 'W' : 'E',
        Latitude: Math.abs(p.lat).toFixed(6), Longitude: Math.abs(p.lon).toFixed(6),
        Speed: (p.speed / 1.852).toFixed(4), GsensorX: '000', GsensorY: '000', GsensorZ: '000',
      };
      return pad(enc('LIGOGPSINFO ' + JSON.stringify(json).replace(/,/g, ', ')), 512);
    });
    // plus a "void" record that must be skipped
    recs.push(pad(enc('LIGOGPSINFO {"status": "V", "Latitude": "1", "Longitude": "1"}'), 512));
    const file = buildMp4(atom('udta', ...recs));
    const res = await extract(arraySource(file));
    expectMatches(res.points, truth);
    crossCheck(file, 'mp4', res.points);
  });
});

describe('LigoGPS edge cases', () => {
  it('returns nothing for a TS file without GPS', async () => {
    const res = await extract(arraySource(buildTs([])));
    expect(res.points).toEqual([]);
    expect(res.container).toBe('mpeg-ts');
  });

  it('returns nothing for an empty file', async () => {
    const res = await extract(arraySource(new Uint8Array(0)));
    expect(res.points).toEqual([]);
    expect(res.container).toBe('unknown');
  });

  it('skips zero-filled blank records', async () => {
    const truth = drive(10, 20, 3);
    const recs = [new Uint8Array(0x84), ...truth.map((p, i) => ligoEncryptedRecord(i, ligoText(p)))];
    const res = await extract(arraySource(buildTs([ligoBlock(recs)])));
    expect(res.points.length).toBe(3);
  });

  it('formats times as the camera does', () => {
    expect(ligoTime(Date.UTC(2024, 0, 2, 3, 4, 5))).toBe('2024/01/02 03:04:05');
  });
});
