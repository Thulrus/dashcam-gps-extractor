import { describe, expect, it } from 'vitest';
import { arraySource } from '../src/lib/gps/bytes';
import { extract } from '../src/lib/gps/extract';
import { buildClips, cameraOf, camerasIn, clipAt, filenameTime, type FileTiming } from '../src/lib/clips';
import {
  firstKeyframe,
  headerPackets,
  keyframeBefore,
  lastFrameStart,
  lastKeyframe,
  offsetForTime,
  probeVideo,
  ptsAfter,
  startsKeyframe,
} from '../src/lib/video/tsutil';
import { cutTs, piecesFor } from '../src/lib/video/export';
import { buildTimedTs, drive, ligoBlock, ligoEncryptedRecord, ligoText } from './fixtures/builders';
import type { GpsPoint } from '../src/lib/gps/types';

const blob = (b: Uint8Array) => new Blob([b as BlobPart]);

describe('camera and clock from file names', () => {
  it('reads the camera letter', () => {
    expect(cameraOf('20261204_152740F.ts')).toEqual({ key: 'f', label: 'Front' });
    expect(cameraOf('DCIM/2024_0101_120000_001R.MP4')).toEqual({ key: 'r', label: 'Rear' });
    expect(cameraOf('20240101-120000-i.mov').key).toBe('i');
    expect(cameraOf('20240101_120000X.ts').label).toBe('Camera X');
  });
  it('groups files with no camera letter by folder', () => {
    expect(cameraOf('Front/NORM0001.MP4')).toEqual({ key: 'dir:Front', label: 'Front' });
    expect(cameraOf('NORM0001.MP4').key).toBe('dir:');
  });
  it('reads the camera clock', () => {
    expect(filenameTime('20261204_152740F.ts')).toBe(Date.UTC(2026, 11, 4, 15, 27, 40));
    expect(filenameTime('2024_0101_120000_001F.MP4')).toBe(Date.UTC(2024, 0, 1, 12, 0, 0));
    expect(filenameTime('NORM0001.MP4')).toBeUndefined();
  });
});

describe('placing clips on the GPS timeline', () => {
  const T0 = Date.UTC(2026, 11, 4, 21, 27, 50);
  /** GPS fix every second; video time 0 is 0.4 s before the first fix. */
  const timing = (path: string, start: number, seconds: number, gps = true): FileTiming => ({
    name: path,
    path,
    container: 'mpeg-ts',
    duration: seconds,
    points: gps
      ? Array.from({ length: seconds }, (_, k): GpsPoint => ({ time: start + 400 + k * 1000, lat: 40, lon: -111, videoTime: 0.4 + k }))
      : [],
  });

  it('uses video timestamps, per camera, and fills GPS-less files from the camera clock', () => {
    // the camera clock in names is 6 h 10 s behind GPS time
    const name = (t: number, cam: string) => {
      const d = new Date(t - 6 * 3600e3 - 10e3);
      const p = (n: number) => String(n).padStart(2, '0');
      return `${d.getUTCFullYear()}${p(d.getUTCMonth() + 1)}${p(d.getUTCDate())}_${p(d.getUTCHours())}${p(d.getUTCMinutes())}${p(d.getUTCSeconds())}${cam}.ts`;
    };
    const files = [
      timing(name(T0, 'F'), T0, 60),
      timing(name(T0, 'R'), T0, 60),
      timing(name(T0 + 60e3, 'F'), T0 + 60e3, 60),
      timing(name(T0 + 120e3, 'F'), T0 + 120e3, 60, false), // no fix in this one
    ];
    const clips = buildClips(files);
    expect(clips).toHaveLength(4);
    const f0 = clips.find((c) => c.file === 0)!;
    expect(f0).toMatchObject({ camera: 'f', start: T0, end: T0 + 60e3, estimated: false });
    expect(clips.find((c) => c.file === 1)).toMatchObject({ camera: 'r', start: T0 });
    expect(clips.find((c) => c.file === 3)).toMatchObject({ camera: 'f', start: T0 + 120e3, estimated: true });

    expect(clipAt(clips, 'f', T0 + 30e3)?.file).toBe(0);
    expect(clipAt(clips, 'f', T0 + 60e3)?.file).toBe(2);
    expect(clipAt(clips, 'r', T0 + 90e3)).toBeUndefined();
    expect(camerasIn(clips, T0, T0 + 200e3, files.map((f) => f.path)).map((c) => c.label)).toEqual(['Front', 'Rear']);
    expect(camerasIn(clips, T0 + 70e3, T0 + 80e3, files.map((f) => f.path)).map((c) => c.key)).toEqual(['f']);
  });

  it('prefers the later clip where two overlap', () => {
    const clips = buildClips([timing('a_20260101_000000F.ts', T0, 60), timing('b_20260101_000056F.ts', T0 + 56e3, 60)]);
    expect(clipAt(clips, 'f', T0 + 58e3)?.file).toBe(1);
  });
});

describe('video timing in MPEG-TS', () => {
  const truth = drive(40.5, -111.9, 10);

  it('stamps each GPS fix with its video time and reports the duration', async () => {
    // 25 fps, a GPS record every 25 frames (1 s), starting at frame 5
    const file = buildTimedTs({
      frames: 250,
      gps: (i) => (i % 25 === 5 ? ligoBlock([ligoEncryptedRecord(i, ligoText(truth[Math.floor(i / 25)]))]) : undefined),
    });
    const res = await extract(arraySource(file));
    expect(res.points).toHaveLength(10);
    res.points.forEach((p, k) => expect(p.videoTime).toBeCloseTo(0.2 + k, 3));
    expect(res.duration).toBeCloseTo(249 / 25 + 1 / 30, 2);

    const [clip] = buildClips([{ name: 'x.ts', path: 'x.ts', container: 'mpeg-ts', duration: res.duration, points: res.points }]);
    expect(clip.start).toBe(truth[0].time - 200);
  });
});

describe('finding frames and keyframes', () => {
  for (const hevc of [false, true]) {
    describe(hevc ? 'H.265' : 'H.264', () => {
      const bytes = buildTimedTs({ frames: 300, gop: 25, hevc });
      const file = blob(bytes);

      it('probes the codec, PID and first PTS', async () => {
        expect(await probeVideo(file)).toEqual({ pts: 900_000, pid: 0x1011, hevc });
      });

      it('finds keyframes, and only keyframes', async () => {
        const probe = (await probeVideo(file))!;
        const keys: number[] = [];
        for (let o = 0; o < bytes.length; o += 188) if (startsKeyframe(bytes.subarray(o, o + 188), probe)) keys.push(o);
        expect(keys).toHaveLength(12);
        for (const k of keys) {
          const hit = await ptsAfter(file, k, probe.pid);
          expect((hit!.pts - probe.pts) / 90000 % 1).toBeCloseTo(0, 5); // every 25 frames = 1 s
        }
        expect(firstKeyframe(bytes, probe)).toBe(keys[0]);
        expect(lastKeyframe(bytes, probe)).toBe(keys.at(-1));
        expect(lastKeyframe(bytes.subarray(keys[0], keys[1]), probe)).toBe(-1); // a keyframe in the first packet doesn't count
      });

      it('maps times to byte offsets', async () => {
        const probe = (await probeVideo(file))!;
        for (const s of [0.4, 3, 7.52, 11.2]) {
          const at = await offsetForTime(file, s, 12, probe);
          const hit = await ptsAfter(file, at, probe.pid);
          expect(Math.abs((hit!.pts - probe.pts) / 90000 - s)).toBeLessThan(0.2);
          const k = await keyframeBefore(file, at, probe);
          const kt = ((await ptsAfter(file, k, probe.pid))!.pts - probe.pts) / 90000;
          expect(kt).toBe(Math.floor(s));
        }
        expect(await offsetForTime(file, 0, 12, probe)).toBe(0);
      });

      it('finds the start of the last frame', async () => {
        const probe = (await probeVideo(file))!;
        const at = await lastFrameStart(file, probe.pid);
        expect(((await ptsAfter(file, at, probe.pid))!.pts - probe.pts) / 90000).toBeCloseTo(299 / 25, 5);
      });
    });
  }

  it('does not mistake H.264 P-slices for H.265 parameter sets', async () => {
    // nal_ref_idc 2, type 1 = 0x41 reads as H.265 VPS (type 32) if the codec is wrong
    const bytes = buildTimedTs({ frames: 30, gop: 100 });
    const probe = (await probeVideo(blob(bytes)))!;
    expect(probe.hevc).toBe(false);
    let keys = 0;
    for (let o = 0; o < bytes.length; o += 188) if (startsKeyframe(bytes.subarray(o, o + 188), probe)) keys++;
    expect(keys).toBe(1); // only frame 0
    // read as H.265, every P-slice would look like a keyframe
    let wrong = 0;
    for (let o = 0; o < bytes.length; o += 188) if (startsKeyframe(bytes.subarray(o, o + 188), { ...probe, hevc: true })) wrong++;
    expect(wrong).toBeGreaterThan(1);
  });

  it('copies the PAT and PMT', async () => {
    const head = await headerPackets(blob(buildTimedTs({ frames: 10 })));
    expect(head.size).toBe(2 * 188);
  });
});

describe('cutting events', () => {
  const T0 = Date.UTC(2026, 0, 1, 12, 0, 0);
  const a = buildTimedTs({ frames: 250, gop: 25, pts0: 1000 });
  const b = buildTimedTs({ frames: 250, gop: 25, pts0: 1000 });
  const files = [new File([a as BlobPart], 'a_F.ts'), new File([b as BlobPart], 'b_F.ts')];
  const clips = [
    { file: 0, camera: 'f', start: T0, end: T0 + 10_000, estimated: false },
    { file: 1, camera: 'f', start: T0 + 10_000, end: T0 + 20_000, estimated: false },
    { file: 1, camera: 'r', start: T0 + 10_000, end: T0 + 20_000, estimated: false },
  ];

  it('splits a range across clips of one camera', () => {
    const ps = piecesFor(clips, 'f', T0 + 7_500, T0 + 12_000, (i) => files[i]);
    expect(ps.map((p) => [p.clip.file, p.from, p.to])).toEqual([
      [0, 7.5, 10],
      [1, 0, 2],
    ]);
  });

  it('cuts original TS bytes from the keyframe before the start', async () => {
    const ps = piecesFor(clips, 'f', T0 + 7_500, T0 + 12_000, (i) => files[i]);
    const out = new Uint8Array(await (await cutTs(ps)).arrayBuffer());
    expect(out.length % 188).toBe(0);
    const res = blob(out);
    const probe = (await probeVideo(res))!;
    expect(probe.pts).toBe(1000 + 7 * 90000); // keyframe at 7 s
    expect(firstKeyframe(out, probe)).toBe(2 * 188); // right after the copied PAT/PMT
    let frames = 0;
    for (let o = 0; o < out.length; o += 188) if (out[o + 1] & 0x40 && ((out[o + 1] & 0x1f) << 8 | out[o + 2]) === 0x1011) frames++;
    // 7.0–10.0 s of the first file (75 frames, minus the last, possibly cut-off frame) + 0–2 s of the second (50)
    expect(frames).toBeGreaterThanOrEqual(74 + 50);
    expect(frames).toBeLessThanOrEqual(75 + 51);
  });
});
