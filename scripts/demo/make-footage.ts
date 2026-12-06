/**
 * Generate synthetic dashcam footage for screenshots and demos.
 *
 *   node scripts/demo/make-footage.ts [outDir=public/sample]
 *
 * The default output is the sample footage the app offers on its landing page.
 * Needs ffmpeg (with libx264 and drawtext). The video is a computer-drawn road,
 * and the GPS track follows public roads around the Golden Gate Bridge
 * (routes.json), encoded as encrypted LigoGPS records inside MPEG-TS, just like
 * a real budget 4K dashcam. Nothing here comes from anyone's real footage.
 */
import { execFileSync } from 'node:child_process';
import { mkdirSync, readFileSync, writeFileSync, rmSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  cat,
  ligoBlock,
  ligoEncryptedRecord,
  ligoText,
  packetize,
  pmtSection,
  privatePes,
  psiPacket,
  type TruthPoint,
} from '../../test/fixtures/builders.ts';

const here = dirname(fileURLToPath(import.meta.url));
const OUT = process.argv[2] ?? 'public/sample';
const CLIP_SECONDS = 60;
/** Camera clock in file names is local time (UTC-7); GPS time is UTC. */
const TZ_OFFSET_MS = -7 * 3600e3;

interface Trip {
  route: number;
  start: number; // UTC ms of the first fix
  top: number; // km/h
  /** altitude (m) as a function of the fraction of the route driven */
  alt: (f: number) => number;
}
const TRIPS: Trip[] = [
  {
    route: 0,
    start: Date.UTC(2026, 4, 16, 17, 24, 30),
    top: 74,
    // Presidio up to the bridge deck (~67 m), Marin hills, down to Sausalito
    alt: (f) => smooth(f, [[0, 12], [0.12, 66], [0.42, 68], [0.55, 88], [0.7, 62], [1, 4]]),
  },
  {
    route: 1,
    start: Date.UTC(2026, 4, 16, 19, 5, 12),
    top: 45,
    alt: (f) => smooth(f, [[0, 4], [0.4, 6], [0.7, 18], [1, 9]]),
  },
];

// ---------------------------------------------------------------------------
// Track: drive each route at a plausible speed, one fix per second

const routes: { name: string; lonlat: [number, number][] }[] = JSON.parse(
  readFileSync(join(here, 'routes.json'), 'utf8'),
).routes;

const R = 6371e3;
const rad = (d: number) => (d * Math.PI) / 180;
function dist(a: [number, number], b: [number, number]) {
  const dLat = rad(b[1] - a[1]);
  const dLon = rad(b[0] - a[0]) * Math.cos(rad((a[1] + b[1]) / 2));
  return R * Math.hypot(dLat, dLon);
}
function bearing(a: [number, number], b: [number, number]) {
  const y = Math.sin(rad(b[0] - a[0])) * Math.cos(rad(b[1]));
  const x = Math.cos(rad(a[1])) * Math.sin(rad(b[1])) - Math.sin(rad(a[1])) * Math.cos(rad(b[1])) * Math.cos(rad(b[0] - a[0]));
  return ((Math.atan2(y, x) * 180) / Math.PI + 360) % 360;
}
function smooth(f: number, pts: [number, number][]) {
  for (let i = 1; i < pts.length; i++) {
    const [f0, v0] = pts[i - 1];
    const [f1, v1] = pts[i];
    if (f <= f1) {
      const t = (f - f0) / (f1 - f0);
      return v0 + (v1 - v0) * (1 - Math.cos(Math.PI * t)) / 2;
    }
  }
  return pts[pts.length - 1][1];
}

function track(trip: Trip): TruthPoint[] {
  const line = routes[trip.route].lonlat;
  const cum = [0];
  for (let i = 1; i < line.length; i++) cum.push(cum[i - 1] + dist(line[i - 1], line[i]));
  const total = cum[cum.length - 1];
  const at = (s: number): [number, number] => {
    s = Math.min(Math.max(s, 0), total);
    let i = cum.findIndex((c) => c >= s);
    if (i <= 0) return line[0];
    const t = (s - cum[i - 1]) / (cum[i] - cum[i - 1] || 1);
    return [line[i - 1][0] + (line[i][0] - line[i - 1][0]) * t, line[i - 1][1] + (line[i][1] - line[i - 1][1]) * t];
  };
  // cornering speed from the turn radius through points 30 m apart (lateral 2.2 m/s²)
  const n = Math.ceil(total);
  const vmax = new Float64Array(n + 1);
  for (let s = 0; s <= n; s++) {
    let turn = Math.abs(bearing(at(s - 30), at(s)) - bearing(at(s), at(s + 30)));
    if (turn > 180) turn = 360 - turn;
    const radius = turn < 0.5 ? Infinity : 30 / (2 * Math.sin(rad(turn) / 2));
    vmax[s] = Math.min(trip.top / 3.6, Math.max(15 / 3.6, Math.sqrt(2.2 * radius)));
  }
  // drivers don't brake for every kink in the map data: average over ~150 m
  const avg = Float64Array.from(vmax, (_, s) => {
    let sum = 0, k = 0;
    for (let j = Math.max(0, s - 75); j <= Math.min(n, s + 75); j++, k++) sum += vmax[j];
    return sum / k;
  });
  vmax.set(avg);
  vmax[0] = 8 / 3.6;
  vmax[n] = 0;
  // accelerate at most 1.8 m/s², brake at most 2.5 m/s²
  for (let s = 1; s <= n; s++) vmax[s] = Math.min(vmax[s], Math.sqrt(vmax[s - 1] ** 2 + 2 * 1.8));
  for (let s = n - 1; s >= 0; s--) vmax[s] = Math.min(vmax[s], Math.sqrt(vmax[s + 1] ** 2 + 2 * 2.5));

  const out: TruthPoint[] = [];
  let s = 0;
  for (let k = 0; s < total - 1; k++) {
    const p = at(s);
    const v = vmax[Math.floor(s)];
    out.push({
      time: trip.start + k * 1000,
      lat: +p[1].toFixed(6),
      lon: +p[0].toFixed(6),
      speed: +(v * 3.6).toFixed(1),
      heading: +bearing(at(s - 5), at(s + 5)).toFixed(1),
      alt: +trip.alt(s / total).toFixed(1),
    });
    // integrate one second in 0.1 s steps
    for (let j = 0; j < 10; j++) s += Math.max(vmax[Math.floor(s)], 0.5) * 0.1;
  }
  return out;
}

// ---------------------------------------------------------------------------
// Video: a drawn road, looped, with a dashcam-style timestamp

const HZ = 330; // horizon row
function roadLoop(dir: 1 | -1, file: string) {
  // classes: 0 sky, 1 hills, 2 verge, 3 asphalt, 4 edge/lane lines, 6 dashboard
  const cls =
    `st(0,Y-${HZ});st(1,abs(X-640-0.18*ld(0)));st(2,1800/max(ld(0),1));` +
    `if(gt(Y,688),6,if(lte(ld(0),0),if(gt(Y,${HZ}-(22+14*sin(X/97+1)+9*sin(X/37))),1,0),` +
    `if(gt(ld(1),1.45*ld(0)),2,if(gt(ld(1),1.36*ld(0)),4,if(gt(ld(1),1.30*ld(0)),3,` +
    `if(lt(ld(1),0.018*ld(0))*lt(mod(ld(2)+${dir}*T*20+1200,12),5),4,3))))))`;
  const sky = `(1-Y/${HZ})`;
  const near = `(1-exp(-ld(2)/400))`;
  const ch = (skyTop: number, skyBottom: number, hill: number, verge: [number, number], road: [number, number], dash: number, line: number) =>
    `st(4,${cls});if(eq(ld(4),0),${skyBottom}-${skyBottom - skyTop}*${sky},if(eq(ld(4),1),${hill},` +
    `if(eq(ld(4),2),${verge[0]}+${verge[1] - verge[0]}*${near},if(eq(ld(4),3),${road[0]}+${road[1] - road[0]}*${near},` +
    `if(eq(ld(4),6),${dash},${line})))))`;
  const r = ch(110, 200, 95, [165, 95], [74, 114], 22, 235);
  const g = ch(160, 222, 112, [150, 110], [76, 116], 22, 235);
  const b = ch(215, 238, 108, [90, 120], [80, 125], 25, 225);
  // 0.6 s at 20 m/s moves the 12 m dash pattern exactly once, so it loops cleanly
  ffmpeg('-f', 'lavfi', '-i', `color=black:s=1280x720:r=25:d=0.6,format=gbrp,geq=r='${r}':g='${g}':b='${b}',format=yuv420p`,
    '-c:v', 'libx264', '-qp', '0', '-g', '15', file);
}

function ffmpeg(...args: string[]) {
  execFileSync('ffmpeg', ['-y', '-hide_banner', '-loglevel', 'error', ...args], { stdio: 'inherit' });
}

const FONT = execFileSync('fc-match', ['-f', '%{file}', 'DejaVu Sans Mono:bold']).toString().trim();

function renderClip(loop: string, seconds: number, cameraClock: number, label: string, file: string) {
  const epoch = Math.round(cameraClock / 1000);
  const stamp = `%{pts\\:gmtime\\:${epoch}\\:%Y/%m/%d %H\\\\\\:%M\\\\\\:%S}`;
  const text = `drawtext=fontfile=${FONT}:fontsize=16:fontcolor=white@0.9:x=18:y=521:text='DEMO ${label}   ${stamp}'`;
  // Kept small because the app serves these as its sample footage: 540p at 15 fps
  // (MPEG-TS packet overhead is per frame) with a keyframe every 4 s.
  ffmpeg('-stream_loop', '-1', '-i', loop, '-t', String(seconds), '-vf', `scale=960:540,fps=15,${text}`,
    '-c:v', 'libx264', '-preset', 'slow', '-crf', '32', '-bf', '0', '-g', '60', '-an',
    '-f', 'mpegts', '-pat_period', '1', '-sdt_period', '10', '-pcr_period', '100', '-mpegts_pmt_start_pid', '0x1000', '-mpegts_start_pid', '0x100', file);
}

// ---------------------------------------------------------------------------
// Mux: add a LigoGPS stream to ffmpeg's TS, one record per second

const VIDEO_PID = 0x100;
const PMT_PID = 0x1000;
const GPS_PID = 0x300;

function readPts(pkt: Uint8Array): number | undefined {
  let o = 4;
  if (pkt[3] & 0x20) o += 1 + pkt[4];
  if (pkt[o] !== 0 || pkt[o + 1] !== 0 || pkt[o + 2] !== 1) return undefined;
  if (!(pkt[o + 7] & 0x80)) return undefined;
  const p = pkt.subarray(o + 9);
  return (
    (p[0] & 0x0e) * 2 ** 29 + p[1] * 2 ** 22 + (p[2] & 0xfe) * 2 ** 14 + p[3] * 2 ** 7 + (p[4] >> 1)
  );
}

/** points[i] is placed 0.4 s + i seconds into the clip, as real cameras do. */
function addGps(ts: Uint8Array, points: TruthPoint[], counter0: number): Uint8Array {
  const out: Uint8Array[] = [];
  let pmtCc = 0;
  let gpsCc = 0;
  let firstPts: number | undefined;
  let next = 0;
  for (let o = 0; o + 188 <= ts.length; o += 188) {
    const pkt = ts.subarray(o, o + 188);
    const pid = ((pkt[1] & 0x1f) << 8) | pkt[2];
    if (pid === PMT_PID) {
      out.push(psiPacket(PMT_PID, pmtSection([[0x1b, VIDEO_PID], [0x06, GPS_PID]]), pmtCc++));
      continue;
    }
    out.push(pkt);
    if (pid !== VIDEO_PID || !(pkt[1] & 0x40)) continue;
    const pts = readPts(pkt);
    if (pts === undefined) continue;
    firstPts ??= pts;
    const t = (pts - firstPts) / 90000;
    while (next < points.length && t >= next + 0.4) {
      const block = ligoBlock([ligoEncryptedRecord(counter0 + next, ligoText(points[next]))]);
      const g = packetize(GPS_PID, privatePes(block), gpsCc);
      gpsCc += g.length;
      out.push(...g);
      next++;
    }
  }
  return cat(...out);
}

// ---------------------------------------------------------------------------

const z2 = (n: number) => String(n).padStart(2, '0');
function fileName(cameraClock: number, cam: string) {
  const d = new Date(cameraClock);
  return `${d.getUTCFullYear()}${z2(d.getUTCMonth() + 1)}${z2(d.getUTCDate())}_${z2(d.getUTCHours())}${z2(d.getUTCMinutes())}${z2(d.getUTCSeconds())}${cam}.ts`;
}

mkdirSync(OUT, { recursive: true });
const tmp = join(OUT, '.tmp');
mkdirSync(tmp, { recursive: true });
const cams = [
  { key: 'F', label: 'FRONT', dir: 1 as const },
  { key: 'R', label: 'REAR', dir: -1 as const },
];
for (const cam of cams) roadLoop(cam.dir, join(tmp, `loop${cam.key}.mp4`));

let counter = 0;
const written: { name: string; size: number }[] = [];
for (const trip of TRIPS) {
  const pts = track(trip);
  console.log(`${routes[trip.route].name}: ${pts.length} s, ${pts.length > 0 ? Math.max(...pts.map((p) => p.speed)) : 0} km/h max`);
  for (let c = 0; c * CLIP_SECONDS < pts.length; c++) {
    const chunk = pts.slice(c * CLIP_SECONDS, (c + 1) * CLIP_SECONDS);
    const seconds = Math.min(CLIP_SECONDS, chunk.length + 1);
    const clock = trip.start + TZ_OFFSET_MS + c * CLIP_SECONDS * 1000;
    for (const cam of cams) {
      const raw = join(tmp, 'clip.ts');
      renderClip(join(tmp, `loop${cam.key}.mp4`), seconds, clock, cam.label, raw);
      const name = fileName(clock, cam.key);
      const bytes = addGps(readFileSync(raw), chunk, counter);
      writeFileSync(join(OUT, name), bytes);
      written.push({ name, size: bytes.length });
      console.log(`  ${name}`);
    }
    counter += chunk.length;
  }
}
rmSync(tmp, { recursive: true });
// the app's "Try it with sample footage" button reads this list
writeFileSync(join(OUT, 'files.json'), JSON.stringify({ files: written }, null, 1) + '\n');
